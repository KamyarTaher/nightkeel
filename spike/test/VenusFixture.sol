// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {RescueBoxFactory, IVToken, IERC20, IComptroller} from "../src/RescueBox.sol";

/// @dev USDT-style zero-first approvals, configurable transfer tax and optional ABI return values.
contract TestAsset is IERC20 {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    uint256 public feeBps;
    bool public noReturn;
    bool public refuseTransfer;
    bool public refuseApproval;

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function setFee(uint256 bps) external {
        feeBps = bps;
    }

    function omitReturns() external {
        noReturn = true;
    }

    function blockRefund(bool blocked) external {
        refuseTransfer = blocked;
    }

    function blockApproval(bool blocked) external {
        refuseApproval = blocked;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        if (refuseApproval) return false;
        require(amount == 0 || allowance[msg.sender][spender] == 0, "reset first");
        allowance[msg.sender][spender] = amount;
        if (noReturn) {
            assembly ("memory-safe") { return(0, 0) }
        }
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external {
        allowance[from][msg.sender] -= amount;
        _move(from, to, amount);
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        if (refuseTransfer) return false;
        _move(msg.sender, to, amount);
        if (noReturn) {
            assembly ("memory-safe") { return(0, 0) }
        }
        return true;
    }

    function _move(address from, address to, uint256 amount) private {
        balanceOf[from] -= amount;
        balanceOf[to] += amount - amount * feeBps / 10_000;
    }
}

/// @dev A balance is 1.5 times the shares behind it, as in a rebasing token. Every balance rounds down on its own, so
///      a transfer can leave dust, move nothing, or credit one unit more than it took.
contract ShareAsset is IERC20 {
    mapping(address => uint256) public shares;
    mapping(address => mapping(address => uint256)) public allowance;

    function balanceOf(address who) public view returns (uint256) {
        return shares[who] * 3 / 2;
    }

    function mintShares(address to, uint256 count) external {
        shares[to] += count;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external {
        allowance[from][msg.sender] -= amount;
        _move(from, to, amount);
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        _move(msg.sender, to, amount);
        return true;
    }

    function _move(address from, address to, uint256 amount) private {
        shares[from] -= amount * 2 / 3;
        shares[to] += amount * 2 / 3;
    }
}

contract TestMarket is IVToken {
    address public immutable underlying;
    address public immutable comptroller;
    mapping(address => uint256) public borrowBalanceStored;
    mapping(address => uint256) public interest;
    uint256 public limit = type(uint256).max;
    uint256 public errorCode;
    bool public paused;

    constructor(address token, address controller) {
        underlying = token;
        comptroller = controller;
    }

    function loan(address who, uint256 debt, uint256 accrued) external {
        borrowBalanceStored[who] = debt;
        interest[who] = accrued;
    }

    function accrue(address who, uint256 amount) external {
        interest[who] += amount;
    }

    function owed(address who) external view returns (uint256) {
        return borrowBalanceStored[who] + interest[who];
    }

    function setLimit(uint256 amount) external {
        limit = amount;
    }

    function setError(uint256 code) external {
        errorCode = code;
    }

    function setPaused(bool value) external {
        paused = value;
    }

    function borrowBalanceCurrent(address who) external returns (uint256) {
        borrowBalanceStored[who] += interest[who];
        interest[who] = 0;
        return borrowBalanceStored[who];
    }

    function repayBorrowBehalf(address who, uint256 amount) external returns (uint256) {
        require(!paused, "paused");
        if (errorCode != 0) return errorCode;
        require(amount <= borrowBalanceStored[who], "excess repayment");
        TestAsset token = TestAsset(underlying);
        uint256 before = token.balanceOf(address(this));
        token.transferFrom(msg.sender, address(this), amount < limit ? amount : limit);
        borrowBalanceStored[who] -= token.balanceOf(address(this)) - before;
        return 0;
    }
}

/// @dev Single USDT debt and a BNB collateral position. USD values have 18 decimals.
contract TestController is IComptroller {
    TestMarket public market;
    mapping(address => uint256) public collateral;
    uint256 public errorCode;

    function list(TestMarket v) external {
        market = v;
    }

    function setError(uint256 code) external {
        errorCode = code;
    }

    function setWeighted(address who, uint256 value) external {
        collateral[who] = value;
    }

    function setFall(address who, uint256 bps) external {
        // Before the crash, 3.125 BNB at $500 with an 80% liquidation threshold.
        collateral[who] = 3.125 ether * 500 * 80 / 100 * (10_000 - bps) / 10_000;
    }

    function markets(address v) external view returns (bool) {
        return address(market) == v;
    }

    function getAccountLiquidity(address who) external view returns (uint256, uint256, uint256) {
        uint256 debt = market.borrowBalanceStored(who);
        uint256 c = collateral[who];
        return (errorCode, c > debt ? c - debt : 0, debt > c ? debt - c : 0);
    }
}

abstract contract VenusFixture is Test {
    TestAsset internal token;
    TestMarket internal market;
    TestController internal controller;
    RescueBoxFactory internal factory;
    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");
    address internal keeper = makeAddr("keeper");
    address internal box;

    function setUp() public virtual {
        token = new TestAsset();
        controller = new TestController();
        market = new TestMarket(address(token), address(controller));
        controller.list(market);
        factory = new RescueBoxFactory(controller);
        market.loan(alice, 1000 ether, 0);
        market.loan(bob, 700 ether, 0);
        controller.setFall(alice, 0);
        controller.setFall(bob, 0);
        box = factory.boxOf(alice, market);
    }
}
