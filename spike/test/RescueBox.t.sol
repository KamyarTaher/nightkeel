// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {RescueBox, RescueBoxFactory, IERC20, IVToken, IComptroller} from "../src/RescueBox.sol";
import {VenusFixture, ShareAsset, TestMarket, TestController} from "./VenusFixture.sol";

/// @dev Exercise the shared lock directly, without relying on any behavior of the underlying asset.
contract GuardProbe is RescueBox {
    constructor(address who, IVToken v) RescueBox(who, v) {}

    function nestedSettlement() external nonReentrant {
        this.settle();
    }

    function nestedReclaim() external nonReentrant {
        this.reclaim();
    }
}

contract RescueBoxTest is VenusFixture {
    function test_sharedGuardAndSubsequentCall() public {
        GuardProbe probe = new GuardProbe(alice, market);
        vm.expectRevert(RescueBox.AlreadySettling.selector);
        probe.nestedSettlement();
        vm.expectRevert(RescueBox.AlreadySettling.selector);
        probe.nestedReclaim();
        token.mint(address(probe), 1 ether);
        (uint256 paid,) = probe.settle();
        assertEq(paid, 1 ether);
    }

    function _rescue(uint256 amount) private returns (uint256 paid, uint256 refunded) {
        token.mint(box, amount);
        vm.prank(keeper);
        (paid, refunded) = factory.rescue(alice, market);
        assertEq(token.balanceOf(box), 0);
        assertEq(token.allowance(box, address(market)), 0);
        assertEq(token.balanceOf(keeper), 0);
    }

    function _untouched(uint256 amount) private view {
        assertEq(token.balanceOf(box), amount);
        assertEq(token.balanceOf(address(market)), 0);
        assertEq(market.borrowBalanceStored(alice), 1000 ether);
        assertEq(token.allowance(box, address(market)), 0);
        assertEq(token.balanceOf(alice), 0);
    }

    /// @dev verify.sh regenerates this replay in memory before running this test. It settles 35 seconds after the
    /// trigger, a moment chosen for the test.
    function test_watcherReplaySettlesAtMeasuredLiquidity() public {
        string memory replay = vm.readFile("test/fixtures/settlement.json");
        uint256 debt = vm.parseJsonUint(replay, ".debt");
        uint256 amount = vm.parseJsonUint(replay, ".payout");
        uint256 floor = vm.parseJsonUint(replay, ".liquidity");
        uint256 deadline = vm.parseJsonUint(replay, ".deadline");
        vm.warp(vm.parseJsonUint(replay, ".settledAt"));
        assertEq(deadline - block.timestamp, 60);
        assertEq(vm.parseJsonUint(replay, ".unassistedThreshold") - block.timestamp, 120);
        market.loan(alice, debt, 0);
        controller.setWeighted(alice, vm.parseJsonUint(replay, ".weighted"));
        token.mint(box, amount);
        vm.prank(keeper);
        (uint256 paid, uint256 refund) = factory.rescueChecked(alice, market, amount, floor, deadline);
        assertEq(paid, amount);
        assertEq(refund, 0);
        assertEq(market.borrowBalanceStored(alice), vm.parseJsonUint(replay, ".remaining"));
        (, uint256 liquidity, uint256 shortfall) = controller.getAccountLiquidity(alice);
        assertEq(shortfall, 0);
        assertEq(liquidity, floor);
        assertEq(token.balanceOf(keeper), 0);
    }

    function test_fall15_healthyThenImproved() public {
        controller.setFall(alice, 1500);
        (, uint256 before,) = controller.getAccountLiquidity(alice);
        assertEq(before, 62.5 ether);
        token.mint(box, 100 ether);
        factory.rescueChecked(alice, market, 100 ether, 162.5 ether, block.timestamp + 1);
        (, uint256 afterLiquidity, uint256 shortfall) = controller.getAccountLiquidity(alice);
        assertEq(afterLiquidity, 162.5 ether);
        assertEq(shortfall, 0);
    }

    function test_fall30_recoversWithOneFifthReserve() public {
        controller.setFall(alice, 3000);
        (,, uint256 shortfall) = controller.getAccountLiquidity(alice);
        assertEq(shortfall, 125 ether);
        token.mint(box, 200 ether);
        factory.rescueChecked(alice, market, 200 ether, 75 ether, block.timestamp + 1);
        (, uint256 liquidity,) = controller.getAccountLiquidity(alice);
        assertEq(liquidity, 75 ether);
    }

    function test_fall50_limitedReserveStillLeavesShortfall() public {
        controller.setFall(alice, 5000);
        token.mint(box, 200 ether);
        vm.expectRevert(abi.encodeWithSelector(RescueBox.LiquidityCheckFailed.selector, 0, 0, 175 ether));
        factory.rescueChecked(alice, market, 200 ether, 0, block.timestamp + 1);
        _untouched(200 ether);
        (uint256 paid,) = _rescue(0);
        assertEq(paid, 200 ether);
        (,, uint256 shortfall) = controller.getAccountLiquidity(alice);
        assertEq(shortfall, 175 ether);
    }

    function test_checkedLiquidityFloorAndControllerErrorRollback() public {
        controller.setFall(alice, 3000);
        token.mint(box, 200 ether);
        vm.expectRevert(abi.encodeWithSelector(RescueBox.LiquidityCheckFailed.selector, 0, 75 ether, 0));
        factory.rescueChecked(alice, market, 200 ether, 75 ether + 1, block.timestamp + 1);
        controller.setError(7);
        vm.expectRevert(abi.encodeWithSelector(RescueBox.LiquidityCheckFailed.selector, 7, 75 ether, 0));
        factory.rescueChecked(alice, market, 200 ether, 0, block.timestamp + 1);
        _untouched(200 ether);
    }

    function test_staleAtDeadlineAndAfter_thenFreshQuote() public {
        uint256 deadline = vm.getBlockTimestamp() + 60;
        token.mint(box, 1 ether);
        vm.warp(deadline);
        vm.expectRevert(RescueBox.Expired.selector);
        factory.rescueChecked(alice, market, 1, 0, deadline);
        vm.warp(deadline + 1);
        vm.expectRevert(RescueBox.Expired.selector);
        factory.rescueChecked(alice, market, 1, 0, deadline);
        _untouched(1 ether);
        (uint256 paid,) = factory.rescueChecked(alice, market, 1 ether, 0, deadline + 2);
        assertEq(paid, 1 ether);
    }

    /// @dev The owner can check the address without asking a node about the loan.
    function test_boxAddressCanBeComputedOffline() public {
        bytes32 initCodeHash = keccak256(bytes.concat(type(RescueBox).creationCode, abi.encode(alice, market)));
        assertEq(vm.computeCreate2Address(bytes32(0), initCodeHash, address(factory)), box);
        assertEq(address(factory.open(alice, market)), box);
        assertGt(box.code.length, 0);
    }

    /// @dev A box says nothing about a reserve. Anyone can create one for any loan, empty, and a later payout still works.
    function test_anyoneCanOpenAnEmptyBoxThatProvesNothing() public {
        vm.recordLogs();
        vm.prank(keeper);
        assertEq(address(factory.open(alice, market)), box);
        assertEq(vm.getRecordedLogs().length, 0);
        assertGt(box.code.length, 0);
        _untouched(0);
        (uint256 paid,) = _rescue(5 ether);
        assertEq(paid, 5 ether);
    }

    /// @dev What a refused checked call leaves in the box waits for the borrower only until someone settles it.
    function test_refusedMoneyCanBeSettledBeforeTheBorrowerReclaims() public {
        controller.setFall(alice, 5000);
        token.mint(box, 200 ether);
        vm.expectRevert(abi.encodeWithSelector(RescueBox.LiquidityCheckFailed.selector, 0, 0, 175 ether));
        factory.rescueChecked(alice, market, 200 ether, 0, block.timestamp + 1);
        vm.prank(keeper);
        factory.rescue(alice, market);
        vm.prank(alice);
        assertEq(RescueBox(box).reclaim(), 0);
        assertEq(token.balanceOf(alice), 0);
        assertEq(market.borrowBalanceStored(alice), 800 ether);
    }

    function test_separateBorrowersSameMarket() public {
        address second = factory.boxOf(bob, market);
        assertNotEq(box, second);
        token.mint(second, 725 ether);
        _rescue(8 ether);
        assertEq(market.borrowBalanceStored(bob), 700 ether);
        assertEq(token.balanceOf(second), 725 ether);
        vm.prank(keeper);
        factory.rescue(bob, market);
        assertEq(market.borrowBalanceStored(alice), 992 ether);
        assertEq(market.borrowBalanceStored(bob), 0);
        assertEq(token.balanceOf(alice), 0);
        assertEq(token.balanceOf(bob), 25 ether);
        assertEq(token.balanceOf(keeper), 0);
    }

    function test_accruedInterestAndNoReturnUSDT() public {
        market.loan(alice, 1000 ether, 3);
        token.omitReturns();
        (uint256 paid, uint256 refund) = _rescue(1000 ether + 7);
        assertEq(paid, 1000 ether + 3);
        assertEq(refund, 4);
        assertEq(token.balanceOf(alice), 4);
        assertEq(market.borrowBalanceStored(alice), 0);
    }

    function test_zeroFirstApprovalAndPartialFillClearsResidue() public {
        market.setLimit(4 ether);
        (uint256 paid, uint256 refund) = _rescue(100 ether);
        assertEq(paid, 4 ether);
        assertEq(refund, 96 ether);
        assertEq(token.balanceOf(alice), refund);
        (paid, refund) = _rescue(1 ether);
        assertEq(paid, 1 ether);
        assertEq(refund, 0);
        assertEq(market.borrowBalanceStored(alice), 995 ether);
    }

    function test_feeOnTransferReportsNetBothWays() public {
        token.setFee(200);
        token.mint(box, 1100 ether);
        vm.expectEmit(true, true, false, true, box);
        emit RescueBox.Rescued(alice, address(market), 980 ether, 98 ether);
        (uint256 paid, uint256 refund) = factory.rescue(alice, market);
        assertEq(paid, 980 ether);
        assertEq(refund, 98 ether);
        assertEq(token.balanceOf(alice), refund);
        assertEq(token.balanceOf(address(market)), paid);
        assertEq(market.borrowBalanceStored(alice), 20 ether);
    }

    function test_netBelowQuoteRollsBack() public {
        token.setFee(100);
        token.mint(box, 100 ether);
        vm.expectRevert(abi.encodeWithSelector(RescueBox.BelowMinimum.selector, 99 ether));
        factory.rescueChecked(alice, market, 100 ether, 0, block.timestamp + 20);
        _untouched(100 ether);
    }

    function test_zeroCreditRollsBack() public {
        market.setLimit(0);
        token.mint(box, 100 ether);
        vm.expectRevert(RescueBox.InvalidCredit.selector);
        factory.rescue(alice, market);
        _untouched(100 ether);
    }

    function test_checkedRequiresPositiveRepaymentEvenWithZeroFloor() public {
        // Empty box must not silently pass settleChecked on stale debt/liquidity even if minRepaid == 0.
        vm.expectRevert(abi.encodeWithSelector(RescueBox.BelowMinimum.selector, 0));
        factory.rescueChecked(alice, market, 0, 0, block.timestamp + 60);
        // Zero debt also fails checked settlement (use best-effort rescue or reclaim for pure refund).
        market.loan(alice, 0, 0);
        token.mint(box, 10 ether);
        vm.expectRevert(abi.encodeWithSelector(RescueBox.BelowMinimum.selector, 0));
        factory.rescueChecked(alice, market, 0, 0, block.timestamp + 60);
        assertEq(token.balanceOf(box), 10 ether);
    }

    function test_emptyReclaimEmitsNoEventAndEnforcesBorrower() public {
        RescueBox deployed = factory.open(alice, market);
        vm.prank(keeper);
        vm.expectRevert(RescueBox.OnlyBorrower.selector);
        deployed.reclaim();
        vm.recordLogs();
        vm.prank(alice);
        assertEq(deployed.reclaim(), 0);
        assertEq(vm.getRecordedLogs().length, 0);
    }

    function test_refusedRefundIsAtomicAndCanBeReclaimed() public {
        token.mint(box, 1100 ether);
        token.blockRefund(true);
        vm.expectRevert(RescueBox.TokenCallFailed.selector);
        factory.rescue(alice, market);
        _untouched(1100 ether);
        RescueBox deployed = factory.open(alice, market);
        vm.prank(alice);
        vm.expectRevert(RescueBox.TokenCallFailed.selector);
        deployed.reclaim();
        token.blockRefund(false);
        // A bare revert returns no data, exactly like a transfer that succeeds without a return value.
        vm.mockCallRevert(address(token), abi.encodeWithSelector(IERC20.transfer.selector), "");
        vm.prank(alice);
        vm.expectRevert(RescueBox.TokenCallFailed.selector);
        deployed.reclaim();
        vm.clearMockedCalls();
        vm.prank(alice);
        assertEq(deployed.reclaim(), 1100 ether);
        assertEq(token.balanceOf(alice), 1100 ether);
        assertEq(token.balanceOf(box), 0);
    }

    function test_codeAndApprovalFailureThenRetrySameBox() public {
        RescueBox deployed = factory.open(alice, market);
        token.mint(box, 6 ether);
        token.blockApproval(true);
        vm.expectRevert(RescueBox.TokenCallFailed.selector);
        deployed.settle();
        token.blockApproval(false);
        market.setError(11);
        vm.expectRevert(abi.encodeWithSelector(RescueBox.RepayFailed.selector, 11));
        deployed.settle();
        _untouched(6 ether);
        market.setError(0);
        (uint256 paid,) = deployed.settle();
        assertEq(paid, 6 ether);
        (paid,) = deployed.settle();
        assertEq(paid, 0);
    }

    function test_onlyBorrowerMayReclaimDuringPause() public {
        market.setPaused(true);
        token.mint(box, 18 ether);
        vm.expectRevert("paused");
        factory.rescue(alice, market);
        _untouched(18 ether);
        RescueBox deployed = factory.open(alice, market);
        vm.prank(keeper);
        vm.expectRevert(RescueBox.OnlyBorrower.selector);
        deployed.reclaim();
        vm.prank(alice);
        assertEq(deployed.reclaim(), 18 ether);
        assertEq(token.balanceOf(alice), 18 ether);
        assertEq(market.borrowBalanceStored(alice), 1000 ether);
    }

    function test_delistedAfterFundingBeforeDeployment() public {
        token.mint(box, 15 ether);
        controller.list(TestMarket(address(0)));
        vm.expectRevert(RescueBoxFactory.MarketNotListed.selector);
        factory.open(alice, market);
        vm.prank(alice);
        RescueBox deployed = factory.openForReclaim(market);
        assertEq(address(deployed), box);
        vm.expectRevert(RescueBox.InvalidMarket.selector);
        deployed.settle();
        vm.prank(alice);
        assertEq(deployed.reclaim(), 15 ether);
        assertEq(token.balanceOf(alice), 15 ether);
    }

    function test_repaidElsewhereBeforeDelivery() public {
        market.loan(alice, 0, 0);
        token.blockApproval(true);
        (uint256 paid, uint256 refund) = _rescue(4 ether);
        assertEq(paid, 0);
        assertEq(refund, 4 ether);
        assertEq(token.balanceOf(alice), 4 ether);
    }

    /// @dev An address the factory names must be one it can deploy. Money sent to any other is lost.
    function _noBox(address who, IVToken v, bytes4 reason) private {
        vm.expectRevert(reason);
        factory.boxOf(who, v);
        vm.expectRevert(reason);
        factory.open(who, v);
    }

    function test_marketAndAddressValidation() public {
        vm.expectRevert(RescueBoxFactory.InvalidAddress.selector);
        new RescueBoxFactory(IComptroller(address(0)));
        vm.expectRevert(RescueBoxFactory.MarketNotListed.selector);
        factory.open(alice, IVToken(address(0)));
        _noBox(address(0), market, RescueBoxFactory.InvalidAddress.selector);
        TestMarket badAsset = new TestMarket(address(0), address(controller));
        controller.list(badAsset);
        _noBox(alice, badAsset, RescueBox.InvalidMarket.selector);
        TestMarket other = new TestMarket(address(token), address(new TestController()));
        controller.list(other);
        _noBox(alice, other, RescueBoxFactory.WrongComptroller.selector);
    }

    /// @dev Rounding dust may stay in a box. It must block neither the repayment nor the borrower's way out.
    function testFuzz_roundingTokenNeitherBlocksNorTraps(uint64 loan, uint64 first, uint64 second) public {
        ShareAsset rebasing = new ShareAsset();
        TestMarket shares = new TestMarket(address(rebasing), address(controller));
        controller.list(shares);
        shares.loan(alice, bound(loan, 10, type(uint64).max), 0);
        address target = factory.boxOf(alice, shares);
        rebasing.mintShares(address(shares), second); // an odd count makes the market round the other way
        rebasing.mintShares(target, bound(first, 2, type(uint64).max));
        uint256 owed = shares.borrowBalanceStored(alice);
        (uint256 paid, uint256 refund) = factory.rescue(alice, shares);
        assertEq(owed - shares.borrowBalanceStored(alice), paid);
        assertEq(rebasing.balanceOf(alice), refund);
        assertLe(rebasing.shares(target), 1);
        rebasing.mintShares(target, second);
        vm.prank(alice);
        RescueBox(target).reclaim();
        assertLe(rebasing.shares(target), 1);
    }

    function test_marketMovedToAnotherControllerCanOnlyBeReclaimed() public {
        RescueBox deployed = factory.open(alice, market);
        token.mint(box, 9 ether);
        vm.mockCall(address(market), abi.encodeCall(IVToken.comptroller, ()), abi.encode(address(new TestController())));
        vm.expectRevert(RescueBox.InvalidMarket.selector);
        deployed.settle();
        _untouched(9 ether);
        vm.prank(alice);
        assertEq(deployed.reclaim(), 9 ether);
    }

    /// @dev Venus adds interest every block, so a floor computed to the wei from an earlier read always fails.
    function test_liquidityFloorNeedsRoomForInterest() public {
        controller.setFall(alice, 3000);
        market.accrue(alice, 3);
        token.mint(box, 200 ether);
        vm.expectRevert(abi.encodeWithSelector(RescueBox.LiquidityCheckFailed.selector, 0, 75 ether - 3, 0));
        factory.rescueChecked(alice, market, 200 ether, 75 ether, block.timestamp + 1);
        (uint256 paid,) = factory.rescueChecked(alice, market, 200 ether, 74.9 ether, block.timestamp + 1);
        assertEq(paid, 200 ether);
    }

    function testFuzz_accounting(uint112 usd, uint112 reserve, uint64 accrued, uint112 maxFill) public {
        market.loan(alice, usd, accrued);
        uint256 debt = uint256(usd) + accrued;
        uint256 limit = uint256(maxFill) + 1;
        market.setLimit(limit);
        (uint256 paid, uint256 refund) = _rescue(reserve);
        uint256 expected = debt < reserve ? debt : reserve;
        if (expected > limit) expected = limit;
        assertEq(paid, expected);
        assertEq(refund + paid, reserve);
        assertEq(token.balanceOf(alice), refund);
        assertEq(market.borrowBalanceCurrent(alice), debt - paid);
    }

    /// @dev A checked rescue meets every limit on freshly accrued debt, or changes nothing.
    function testFuzz_checkedMeetsItsLimitsOrChangesNothing(uint16 bps, uint96 reserve, uint96 least, uint64 accrued)
        public
    {
        controller.setFall(alice, bound(bps, 0, 10_000));
        market.accrue(alice, accrued);
        uint256 amount = bound(reserve, 0, 1100 ether);
        uint256 floor = bound(least, 0, 300 ether);
        token.mint(box, amount);
        try factory.rescueChecked(alice, market, 1, floor, block.timestamp + 1) returns (uint256 paid, uint256) {
            (, uint256 liquidity, uint256 shortfall) = controller.getAccountLiquidity(alice);
            assertGt(paid, 0);
            assertEq(shortfall, 0);
            assertGe(liquidity, floor);
            assertEq(market.interest(alice), 0);
            assertEq(market.borrowBalanceStored(alice), 1000 ether + accrued - paid);
        } catch {
            _untouched(amount);
        }
    }

    function testFuzz_priceAndReserve(uint16 bps, uint96 reserve) public {
        uint256 fall = bound(bps, 0, 10_000);
        controller.setFall(alice, fall);
        (uint256 paid,) = _rescue(bound(reserve, 0, 1000 ether));
        uint256 c = 1250 ether * (10_000 - fall) / 10_000;
        uint256 debt = 1000 ether - paid;
        (, uint256 liquidity, uint256 shortfall) = controller.getAccountLiquidity(alice);
        assertEq(shortfall, debt > c ? debt - c : 0);
        assertEq(liquidity, c > debt ? c - debt : 0);
    }

    function testFuzz_netTransferAccounting(uint96 reserve, uint16 feeBps) public {
        uint256 bps = bound(feeBps, 0, 1500);
        token.setFee(bps);
        (uint256 paid, uint256 refund) = _rescue(reserve);
        uint256 gross = reserve < 1000 ether ? reserve : 1000 ether;
        uint256 excess = reserve - gross;
        assertEq(paid, gross - gross * bps / 10_000);
        assertEq(refund, excess - excess * bps / 10_000);
        assertEq(1000 ether - market.borrowBalanceStored(alice), paid);
        assertEq(token.balanceOf(alice), refund);
    }
}
