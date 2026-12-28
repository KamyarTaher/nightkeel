// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

interface IERC20 {
    function balanceOf(address) external view returns (uint256);
    function allowance(address owner, address spender) external view returns (uint256);
    function approve(address spender, uint256 amount) external returns (bool);
    function transfer(address recipient, uint256 amount) external returns (bool);
}

interface IVToken {
    function underlying() external view returns (address);
    function comptroller() external view returns (address);
    function borrowBalanceCurrent(address account) external returns (uint256);
    function borrowBalanceStored(address account) external view returns (uint256);
    function repayBorrowBehalf(address borrower, uint256 amount) external returns (uint256);
}

interface IComptroller {
    function markets(address vToken) external view returns (bool isListed);
    function getAccountLiquidity(address account) external view returns (uint256, uint256, uint256);
}

/// @notice One borrower, one listed ERC-20 market. Relayers cannot choose a recipient or charge a fee.
contract RescueBox {
    address public immutable borrower;
    IVToken public immutable market;
    IERC20 public immutable asset;
    IComptroller public immutable comptroller;
    bool private transient entered;

    /// @dev Both amounts are net credits, measured at Venus and the borrower respectively.
    event Rescued(address indexed borrower, address indexed market, uint256 repaid, uint256 returned);

    error InvalidMarket();
    error RepayFailed(uint256 code);
    error InvalidCredit();
    error TokenCallFailed();
    error OnlyBorrower();
    error AlreadySettling();
    error Expired();
    error BelowMinimum(uint256 repaid);
    error LiquidityCheckFailed(uint256 code, uint256 liquidity, uint256 shortfall);

    /// @dev The factory checks the pair before it names or creates a box.
    constructor(address borrower_, IVToken market_) {
        borrower = borrower_;
        market = market_;
        asset = IERC20(market_.underlying());
        comptroller = IComptroller(market_.comptroller());
    }

    modifier nonReentrant() {
        if (entered) revert AlreadySettling();
        entered = true;
        _;
        entered = false;
    }

    /// @notice Best effort. A partial repayment need not clear the shortfall.
    function settle() external nonReentrant returns (uint256 repaid, uint256 returned) {
        return _settle();
    }

    /// @notice Atomically require a net debt reduction and zero shortfall with a liquidity floor.
    /// @param minLiquidity Minimum Venus account liquidity in 1e18 USD units, not a health factor.
    /// @dev These checks bind this call only. Settlement of landed funds remains permissionless.
    function settleChecked(uint256 minRepaid, uint256 minLiquidity, uint256 deadline)
        external
        nonReentrant
        returns (uint256 repaid, uint256 returned)
    {
        if (block.timestamp >= deadline) revert Expired();
        (repaid, returned) = _settle();
        if (repaid == 0 || repaid < minRepaid) revert BelowMinimum(repaid);
        (uint256 code, uint256 liquidity, uint256 shortfall) = comptroller.getAccountLiquidity(borrower);
        if (code != 0 || shortfall != 0 || liquidity < minLiquidity) {
            revert LiquidityCheckFailed(code, liquidity, shortfall);
        }
    }

    function _settle() private returns (uint256 repaid, uint256 returned) {
        uint256 balance = asset.balanceOf(address(this));
        if (balance == 0) return (0, 0);
        if (!comptroller.markets(address(market)) || market.comptroller() != address(comptroller)) {
            revert InvalidMarket();
        }

        uint256 debt = market.borrowBalanceCurrent(borrower);
        if (debt != 0) {
            uint256 amount = balance < debt ? balance : debt;
            _token(abi.encodeCall(IERC20.approve, (address(market), amount)));
            uint256 code = market.repayBorrowBehalf(borrower, amount);
            if (code != 0) revert RepayFailed(code);
            // No allowance outlives a settlement, so the approval above always starts from zero, as USDT requires.
            if (asset.allowance(address(this), address(market)) != 0) {
                _token(abi.encodeCall(IERC20.approve, (address(market), 0)));
            }
            // Interest accrued above. Read the post-payment principal at the same borrow index.
            repaid = debt - market.borrowBalanceStored(borrower);
            if (repaid == 0) revert InvalidCredit();
        }
        returned = _refund();
        emit Rescued(borrower, address(market), repaid, returned);
    }

    /// @notice Independent of oracle, listing and repayment availability. Only the borrower may withdraw.
    function reclaim() external nonReentrant returns (uint256 returned) {
        if (msg.sender != borrower) revert OnlyBorrower();
        returned = _refund();
        if (returned != 0) emit Rescued(borrower, address(market), 0, returned);
    }

    /// @dev Sends what is left and reports what arrived. A token that rounds may leave dust here, never a revert.
    function _refund() private returns (uint256) {
        uint256 amount = asset.balanceOf(address(this));
        if (amount == 0) return 0;
        uint256 before = asset.balanceOf(borrower);
        _token(abi.encodeCall(IERC20.transfer, (borrower, amount)));
        return asset.balanceOf(borrower) - before;
    }

    // Some USDT implementations omit the ABI return value.
    function _token(bytes memory data) private {
        (bool ok, bytes memory ret) = address(asset).call(data);
        if (!ok || (ret.length != 0 && (ret.length != 32 || abi.decode(ret, (uint256)) != 1))) {
            revert TokenCallFailed();
        }
    }
}

/// @notice CREATE2 addresses include the exact RescueBox creation bytecode. Recompute after every build change.
contract RescueBoxFactory {
    IComptroller public immutable comptroller;

    error InvalidAddress();
    error MarketNotListed();
    error WrongComptroller();

    constructor(IComptroller comptroller_) {
        if (address(comptroller_).code.length == 0) revert InvalidAddress();
        comptroller = comptroller_;
    }

    /// @notice The box of one loan, whether or not it exists yet.
    /// @dev Reverts for a pair whose box could never be deployed, such as vBNB. Money sent there would be lost.
    function boxOf(address borrower, IVToken market) public view returns (address) {
        if (borrower == address(0)) revert InvalidAddress();
        if (market.comptroller() != address(comptroller)) revert WrongComptroller();
        if (market.underlying().code.length == 0) revert RescueBox.InvalidMarket();
        bytes32 codeHash = keccak256(bytes.concat(type(RescueBox).creationCode, abi.encode(borrower, market)));
        return address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(this), bytes32(0), codeHash)))));
    }

    function rescue(address borrower, IVToken market) external returns (uint256 repaid, uint256 returned) {
        return open(borrower, market).settle();
    }

    function rescueChecked(address borrower, IVToken market, uint256 minRepaid, uint256 minLiquidity, uint256 deadline)
        external
        returns (uint256 repaid, uint256 returned)
    {
        return open(borrower, market).settleChecked(minRepaid, minLiquidity, deadline);
    }

    function open(address borrower, IVToken market) public returns (RescueBox box) {
        if (!comptroller.markets(address(market))) revert MarketNotListed();
        return _deploy(borrower, market);
    }

    /// @notice Can deploy a prefunded box for its borrower after delisting. Then call reclaim() on the box.
    function openForReclaim(IVToken market) external returns (RescueBox box) {
        return _deploy(msg.sender, market);
    }

    function _deploy(address borrower, IVToken market) private returns (RescueBox box) {
        box = RescueBox(boxOf(borrower, market));
        if (address(box).code.length == 0) box = new RescueBox{salt: bytes32(0)}(borrower, market);
    }
}
