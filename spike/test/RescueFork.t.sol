// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test, console2} from "forge-std/Test.sol";
import {RescueBox, RescueBoxFactory, IVToken, IERC20, IComptroller} from "../src/RescueBox.sol";

interface IVBNB {
    function mint() external payable;
    function balanceOf(address) external view returns (uint256);
}

interface IVBep20 is IVToken {
    function borrow(uint256) external returns (uint256);
}

interface IVenus is IComptroller {
    function enterMarkets(address[] calldata) external returns (uint256[] memory);
    function oracle() external view returns (address);
    function liquidatorContract() external view returns (address);
}

interface IOracle {
    function getUnderlyingPrice(address vToken) external view returns (uint256);
}

interface ILiquidator {
    function liquidateBorrow(address vToken, address borrower, uint256 repayAmount, address vTokenCollateral)
        external
        payable;
}

/// Real Venus Core Pool, real BSC-USD, forked from BNB Chain mainnet. Only the BNB price is moved.
contract RescueForkTest is Test {
    IVenus constant VENUS = IVenus(0xfD36E2c2a6789Db23113685031d7F16329158384);
    address constant VBNB = 0xA07c5b74C9B40447a954e1466938b865b6BBea36;
    IVBep20 constant VUSDT = IVBep20(0xfD5840Cd36d94D7229439859C0112a4185BC0255);
    IERC20 constant USDT = IERC20(0x55d398326f99059fF775485246999027B3197955);

    RescueBoxFactory factory;
    address borrower = makeAddr("borrower");
    address stranger = makeAddr("stranger");
    uint256 price0;

    function setUp() public {
        vm.createSelectFork("bsc");
        factory = new RescueBoxFactory(VENUS);
        price0 = IOracle(VENUS.oracle()).getUnderlyingPrice(VBNB);
        _openLoan(borrower, 78); // Venus allows 80%
    }

    /// Supply 10 BNB, borrow USDT for this percentage of the collateral value, and spend it.
    function _openLoan(address who, uint256 percent) internal returns (uint256 debt) {
        debt = price0 * 10 * percent / 100;
        vm.deal(who, 10 ether);
        address[] memory m = new address[](1);
        m[0] = VBNB;
        vm.startPrank(who);
        IVBNB(VBNB).mint{value: 10 ether}();
        VENUS.enterMarkets(m);
        require(VUSDT.borrow(debt) == 0, "borrow");
        USDT.transfer(address(0xBEEF), USDT.balanceOf(who));
        vm.stopPrank();
    }

    function _bnbFalls(uint256 bps) internal {
        address o = VENUS.oracle();
        vm.mockCall(o, abi.encodeCall(IOracle.getUnderlyingPrice, (VBNB)), abi.encode(price0 * (10_000 - bps) / 10_000));
    }

    function _short() internal view returns (uint256) {
        return _shortOf(borrower);
    }

    function test_rescue_lifts_the_loan_back_above_water() public {
        _bnbFalls(500);
        uint256 s = _short();
        assertGt(s, 0, "the loan must be liquidatable first");
        address box = factory.boxOf(borrower, VUSDT);
        assertEq(box.code.length, 0, "no trace on chain before the first rescue");
        deal(address(USDT), box, 400 ether); // what a NEAR Intents payout does: a plain token transfer
        vm.prank(stranger);
        uint256 g = gasleft();
        (uint256 repaid, uint256 returned) = factory.rescue(borrower, VUSDT);
        g -= gasleft();
        assertEq(repaid, 400 ether);
        assertEq(returned, 0);
        assertEq(_short(), 0, "no longer liquidatable");
        assertEq(USDT.balanceOf(stranger), 0);
        console2.log("shortfall before rescue, USD", s / 1e18);
        console2.log("gas, first rescue (creates the box)", g);
        deal(address(USDT), box, 50 ether);
        g = gasleft();
        factory.rescue(borrower, VUSDT);
        g -= gasleft();
        console2.log("gas, next rescue", g);
    }

    function test_checked_rescue_measures_venus_liquidity_and_clears_approval() public {
        _bnbFalls(500);
        uint256 beforeDebt = VUSDT.borrowBalanceCurrent(borrower);
        address box = factory.boxOf(borrower, VUSDT);
        deal(address(USDT), box, 400 ether);
        vm.prank(stranger);
        (uint256 paid, uint256 refund) =
            factory.rescueChecked(borrower, VUSDT, 400 ether, 1 ether, block.timestamp + 60);
        assertEq(paid, beforeDebt - VUSDT.borrowBalanceStored(borrower));
        assertEq(refund, 0);
        assertEq(USDT.allowance(box, address(VUSDT)), 0);
        (uint256 code, uint256 liquidity, uint256 shortfall) = VENUS.getAccountLiquidity(borrower);
        assertEq(code, 0);
        assertGe(liquidity, 1 ether);
        assertEq(shortfall, 0);
    }

    function test_without_rescue_the_borrower_pays_the_penalty() public {
        _bnbFalls(500);
        ILiquidator liq = ILiquidator(VENUS.liquidatorContract());
        uint256 debt = VUSDT.borrowBalanceCurrent(borrower);
        uint256 vBefore = IVBNB(VBNB).balanceOf(borrower);
        deal(address(USDT), stranger, debt);
        vm.startPrank(stranger);
        USDT.approve(address(liq), type(uint256).max);
        liq.liquidateBorrow(address(VUSDT), borrower, debt / 2, VBNB);
        vm.stopPrank();
        uint256 paid = debt - VUSDT.borrowBalanceCurrent(borrower);
        uint256 lostShare = (vBefore - IVBNB(VBNB).balanceOf(borrower)) * 1e18 / vBefore;
        uint256 lostUsd = lostShare * 10 * (price0 * 9500 / 10_000) / 1e18;
        console2.log("debt repaid by the liquidator, USD", paid / 1e18);
        console2.log("collateral taken from the borrower, USD", lostUsd / 1e18);
        console2.log("penalty, USD", (lostUsd - paid) / 1e18);
        assertGt(lostUsd, paid, "the borrower must lose more than was repaid");
    }

    function test_a_loan_cannot_be_rescued_without_money() public {
        _bnbFalls(500);
        uint256 s = _short();
        factory.rescue(borrower, VUSDT);
        assertApproxEqRel(_short(), s, 0.0001e18, "an empty box changes nothing");
    }

    function test_leftover_goes_to_the_borrower() public {
        uint256 debt = VUSDT.borrowBalanceCurrent(borrower);
        deal(address(USDT), factory.boxOf(borrower, VUSDT), debt + 25 ether);
        vm.prank(stranger);
        (, uint256 returned) = factory.rescue(borrower, VUSDT);
        assertEq(returned, 25 ether);
        assertEq(USDT.balanceOf(borrower), 25 ether);
        assertEq(VUSDT.borrowBalanceCurrent(borrower), 0);
    }

    /// Venus can pause repayments. The money must not be trapped, and only the borrower may take it.
    function test_if_repayment_is_paused_the_borrower_gets_the_money_back() public {
        address box = factory.boxOf(borrower, VUSDT);
        deal(address(USDT), box, 300 ether);
        vm.mockCallRevert(address(VUSDT), abi.encodeWithSelector(IVToken.repayBorrowBehalf.selector), "paused");
        vm.expectRevert();
        factory.rescue(borrower, VUSDT);
        factory.open(borrower, VUSDT);
        vm.prank(stranger);
        vm.expectRevert(RescueBox.OnlyBorrower.selector);
        RescueBox(box).reclaim();
        vm.prank(borrower);
        assertEq(RescueBox(box).reclaim(), 300 ether);
        assertEq(USDT.balanceOf(borrower), 300 ether);
        assertEq(USDT.balanceOf(box), 0);
    }

    function test_an_unlisted_market_is_refused() public {
        vm.expectRevert(RescueBoxFactory.MarketNotListed.selector);
        factory.rescue(borrower, IVToken(address(USDT)));
    }

    /// vBNB is listed but has no underlying token, so its box could never be created and money sent there would be lost.
    function test_the_bnb_market_gets_no_address() public {
        assertTrue(VENUS.markets(VBNB));
        vm.expectRevert();
        factory.boxOf{gas: 1_000_000}(borrower, IVToken(VBNB)); // vBNB burns whatever gas an unknown call brings
    }

    /// The claim on the front page. Loan health 1.25: the public sees it break at -20%.
    /// With a reserve worth 20% of the debt it really breaks at -36%.
    function test_a_reserve_of_one_fifth_moves_the_real_breaking_point() public {
        address b2 = makeAddr("borrower2");
        uint256 debt0 = _openLoan(b2, 64); // 0.80 / 1.25 = 0.64 of the collateral value

        _bnbFalls(1900);
        assertEq(_shortOf(b2), 0, "-19%: still safe without help");
        _bnbFalls(2100);
        assertGt(_shortOf(b2), 0, "-21%: what everyone expects, the loan breaks");

        _bnbFalls(3500);
        assertGt(_shortOf(b2), 0, "-35%: far under water without the reserve");
        deal(address(USDT), factory.boxOf(b2, VUSDT), debt0 / 5);
        factory.rescue(b2, VUSDT);
        assertEq(_shortOf(b2), 0, "-35%: safe with the hidden reserve");
        _bnbFalls(3700);
        assertGt(_shortOf(b2), 0, "-37%: the reserve is not magic, the loan breaks here");
    }

    function _shortOf(address a) internal view returns (uint256 s) {
        (,, s) = VENUS.getAccountLiquidity(a);
    }

    /// Whoever calls and whatever lands, every cent ends in the loan or with the borrower.
    function testFuzz_money_has_only_two_ways_out(address caller, uint96 amount) public {
        vm.assume(caller != borrower && caller != address(0) && caller.code.length == 0 && uint160(caller) > 0xffff);
        address box = factory.boxOf(borrower, VUSDT);
        vm.assume(caller != box);
        uint256 debt = VUSDT.borrowBalanceCurrent(borrower);
        uint256 callerBefore = USDT.balanceOf(caller);
        deal(address(USDT), box, amount);
        vm.prank(caller);
        (uint256 repaid, uint256 returned) = factory.rescue(borrower, VUSDT);
        assertEq(repaid + returned, amount);
        assertEq(USDT.balanceOf(box), 0);
        assertEq(USDT.balanceOf(caller), callerBefore);
        assertEq(USDT.balanceOf(borrower), returned);
        assertApproxEqAbs(debt - VUSDT.borrowBalanceCurrent(borrower), repaid, 1e6);
    }
}
