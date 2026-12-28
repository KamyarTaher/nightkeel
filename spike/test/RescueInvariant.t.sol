// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {RescueBoxFactory} from "../src/RescueBox.sol";
import {VenusFixture, TestAsset, TestMarket} from "./VenusFixture.sol";

/// @dev Each borrower has a separate ledger of deposits. A successful call drains only its own box.
contract RescueHandler is Test {
    TestAsset private immutable token;
    TestMarket private immutable market;
    RescueBoxFactory private immutable factory;
    address[2] private borrowers;
    mapping(address => uint256) public funded;
    mapping(address => uint256) public accrued;

    constructor(TestAsset t, TestMarket v, RescueBoxFactory f, address a, address b) {
        token = t;
        market = v;
        factory = f;
        borrowers = [a, b];
    }

    function fund(bool second, uint96 amount) external {
        address who = borrowers[second ? 1 : 0];
        uint256 value = bound(amount, 1, 500 ether);
        funded[who] += value;
        token.mint(factory.boxOf(who, market), value);
    }

    function accrue(bool second, uint64 interest) external {
        address who = borrowers[second ? 1 : 0];
        accrued[who] += interest;
        market.accrue(who, interest);
    }

    function settle(bool second, uint96 maxFill) external {
        address who = borrowers[second ? 1 : 0];
        address box = factory.boxOf(who, market);
        uint256 balance = token.balanceOf(box);
        uint256 debt = market.owed(who);
        market.setLimit(bound(maxFill, 1, 1000 ether));
        (uint256 paid, uint256 refund) = factory.rescue(who, market);
        assertEq(paid + refund, balance);
        assertEq(debt - market.owed(who), paid);
        assertEq(token.balanceOf(box), 0);
    }

    function reclaim(bool second) external {
        address who = borrowers[second ? 1 : 0];
        uint256 debt = market.owed(who);
        uint256 wallet = token.balanceOf(who);
        uint256 balance = token.balanceOf(factory.boxOf(who, market));
        market.setPaused(true);
        vm.startPrank(who);
        uint256 returned = factory.openForReclaim(market).reclaim();
        vm.stopPrank();
        market.setPaused(false);
        assertEq(market.owed(who), debt);
        assertEq(returned, balance);
        assertEq(token.balanceOf(who), wallet + balance);
    }
}

contract RescueInvariantTest is VenusFixture {
    RescueHandler private handler;

    function setUp() public override {
        super.setUp();
        handler = new RescueHandler(token, market, factory, alice, bob);
        targetContract(address(handler));
    }

    function _checkLoan(address who, uint256 initialDebt) private view returns (uint256 paid) {
        address predicted = factory.boxOf(who, market);
        paid = initialDebt + handler.accrued(who) - market.owed(who);
        assertEq(handler.funded(who), paid + token.balanceOf(who) + token.balanceOf(predicted));
        assertEq(token.allowance(predicted, address(market)), 0);
    }

    function invariant_perBorrowerConservation() public view {
        uint256 totalPaid = _checkLoan(alice, 1000 ether) + _checkLoan(bob, 700 ether);
        assertEq(token.balanceOf(address(market)), totalPaid);
        assertEq(token.balanceOf(address(handler)), 0);
        assertEq(token.balanceOf(address(factory)), 0);
    }
}
