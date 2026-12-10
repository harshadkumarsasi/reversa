// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

// Tests from the audit (docs/AUDIT.md). Two kinds:
//   test_regression_*  a FIXED finding. The test asserts the bad behaviour is now blocked.
//   test_limitation_*  an ACCEPTED or DOCUMENTED finding (see docs/AUDIT.md and SPEC.md §12).
//                      The test PASSES because the described behaviour still happens, on purpose.
//                      If one starts failing, the contract changed: update the docs.

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Reversa} from "../../src/Reversa.sol";
import {MockUSD8} from "../../src/mocks/MockUSD8.sol";

/// MockUSD8 with a USDC-style blacklist: any transfer from or to a blacklisted address reverts.
contract BlacklistUSD8 is MockUSD8 {
    mapping(address => bool) public blacklisted;

    error Blacklisted(address who);

    function setBlacklisted(address a, bool b) external {
        blacklisted[a] = b;
    }

    function _update(address from, address to, uint256 value) internal override {
        if (blacklisted[from]) revert Blacklisted(from);
        if (blacklisted[to]) revert Blacklisted(to);
        super._update(from, to, value);
    }
}

contract ReversaAuditTest is Test {
    BlacklistUSD8 token;
    Reversa rev;

    address owner = makeAddr("owner");
    address payout = makeAddr("payout");
    address feeRecipient = makeAddr("feeRecipient");
    address agent = makeAddr("agent");
    address buyer = makeAddr("buyer");
    address buyer2 = makeAddr("buyer2");
    address attacker = makeAddr("attacker"); // controls the stolen agent key AND shops as a customer

    uint32 constant HOLD = 300;
    uint16 constant FEE_BPS = 100;

    function setUp() public {
        vm.warp(1_700_000_000);
        token = new BlacklistUSD8();
        rev = new Reversa(IERC20(address(token)), owner, payout, HOLD, FEE_BPS, feeRecipient);
        address[3] memory ps = [buyer, buyer2, attacker];
        for (uint256 i = 0; i < 3; i++) {
            token.mint(ps[i], 1_000e6);
            vm.prank(ps[i]);
            token.approve(address(rev), type(uint256).max);
        }
    }

    function _pay(address who, bytes32 id, uint256 amount) internal returns (bytes32) {
        vm.prank(who);
        rev.pay(id, amount);
        return rev.orderKeyOf(who, id);
    }

    // ------------------------------------------------------------------
    // L-1: re-calling setAgent (e.g. only to extend expiry) refills the lifetime budget.
    // ------------------------------------------------------------------
    function test_limitation_L1_setAgentRenewalResetsLifetimeBudget() public {
        vm.prank(owner);
        rev.setAgent(agent, uint64(block.timestamp + 1 days), 20e6, 100e6, 20e6); // lifetime 20

        bytes32 k1 = _pay(buyer, "o1", 50e6);
        vm.prank(agent);
        rev.refund(k1, 20e6, 0); // lifetime budget used up
        assertEq(rev.agentBudgetRemaining(), 0);

        // Owner only wants to extend the expiry by a week, same limits.
        vm.prank(owner);
        rev.setAgent(agent, uint64(block.timestamp + 8 days), 20e6, 100e6, 20e6);

        bytes32 k2 = _pay(buyer2, "o2", 50e6);
        vm.prank(agent);
        rev.refund(k2, 20e6, 0); // succeeds: lifetime spend is now 40 against a "20" cap
        assertEq(rev.totalSpent(), 20e6, "counter reset, history of the first 20 is gone");
    }

    // ------------------------------------------------------------------
    // M-1 (the PoC was first named L2): hijacked agent + attacker as customer = refund of the
    //      attacker's own purchase.
    //      The money goes "back to the payer" as promised, but the payer IS the attacker.
    // ------------------------------------------------------------------
    function test_limitation_M1_hijackedAgentRefundsAttackersOwnPurchases() public {
        vm.prank(owner);
        rev.setAgent(agent, uint64(block.timestamp + 30 days), 20e6, 50e6, 400e6);

        uint256 before = token.balanceOf(attacker);
        // Attacker buys 3 items of 20 (merchant's app sees a valid payment and ships).
        bytes32 a1 = _pay(attacker, "x1", 20e6);
        bytes32 a2 = _pay(attacker, "x2", 20e6);
        bytes32 a3 = _pay(attacker, "x3", 20e6);
        // With the stolen agent key, attacker refunds them inside the hold window.
        vm.startPrank(agent);
        rev.refund(a1, 20e6, 5);
        rev.refund(a2, 20e6, 5);
        rev.refund(a3, 10e6, 5); // daily budget 50 caps this window
        vm.stopPrank();
        assertEq(token.balanceOf(attacker), before - 10e6, "got 50 back, goods kept");
    }

    // L-2b: same key can burn the whole budget on self-made orders, so real customers get refused.
    function test_limitation_L2_agentBurnsBudgetOnSelfOrders_DoSForRealCustomers() public {
        vm.prank(owner);
        rev.setAgent(agent, uint64(block.timestamp + 30 days), 20e6, 50e6, 400e6);
        token.mint(agent, 100e6);
        vm.prank(agent);
        token.approve(address(rev), type(uint256).max);

        bytes32 real = _pay(buyer, "real", 20e6);
        // The agent pays its own orders and refunds them to itself: costs it nothing but gas.
        for (uint256 i = 0; i < 3; i++) {
            bytes32 k = _pay(agent, bytes32(i + 100), 20e6);
            vm.prank(agent);
            rev.refund(k, i < 2 ? 20e6 : 10e6, 0);
        }
        assertEq(rev.previewRefund(agent, real, 1), rev.CODE_DAILY_BUDGET_EXCEEDED());
    }

    // ------------------------------------------------------------------
    // L-3: blacklisted payer. previewRefund says OK (0) but refund reverts with a token error.
    //      The order can still be settled, so funds are not stuck.
    // ------------------------------------------------------------------
    function test_limitation_L3_blacklistedPayer_previewSaysOkButRefundReverts() public {
        bytes32 k = _pay(buyer, "o", 50e6);
        token.setBlacklisted(buyer, true);

        assertEq(rev.previewRefund(owner, k, 10e6), 0, "preview: OK");
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(BlacklistUSD8.Blacklisted.selector, buyer));
        rev.refund(k, 10e6, 0);

        vm.warp(block.timestamp + HOLD);
        rev.settle(k); // money goes to the merchant instead
        assertEq(token.balanceOf(address(rev)), 0);
    }

    // L-3b: blacklisted payout blocks EVERY settle until the owner calls setPayout.
    function test_limitation_L3b_blacklistedPayoutBlocksAllSettles_untilSetPayout() public {
        bytes32 k1 = _pay(buyer, "o1", 50e6);
        bytes32 k2 = _pay(buyer2, "o2", 50e6);
        token.setBlacklisted(payout, true);
        vm.warp(block.timestamp + HOLD);

        vm.expectRevert(abi.encodeWithSelector(BlacklistUSD8.Blacklisted.selector, payout));
        rev.settle(k1);
        vm.expectRevert(abi.encodeWithSelector(BlacklistUSD8.Blacklisted.selector, payout));
        rev.settle(k2);
        // Refunds are also closed now (hold window over): funds wait on the owner key.
        vm.prank(owner);
        vm.expectRevert(Reversa.HoldWindowClosed.selector);
        rev.refund(k1, 1, 0);

        vm.prank(owner);
        rev.setPayout(makeAddr("newPayout"));
        rev.settle(k1);
        rev.settle(k2);
        assertEq(token.balanceOf(address(rev)), 0);
    }

    // L-3c: same for feeRecipient (whenever fee > 0).
    function test_limitation_L3c_blacklistedFeeRecipientBlocksSettle() public {
        bytes32 k = _pay(buyer, "o", 50e6);
        token.setBlacklisted(feeRecipient, true);
        vm.warp(block.timestamp + HOLD);
        vm.expectRevert(abi.encodeWithSelector(BlacklistUSD8.Blacklisted.selector, feeRecipient));
        rev.settle(k);
    }

    // ------------------------------------------------------------------
    // L-4 (FIXED): payout or feeRecipient used to be settable to the Reversa contract itself, so
    //      settled money was locked forever. Now rejected with SelfRecipient everywhere.
    // ------------------------------------------------------------------
    function test_regression_L4_payoutCannotBeTheContract() public {
        bytes32 k = _pay(buyer, "o", 50e6);
        vm.prank(owner);
        vm.expectRevert(Reversa.SelfRecipient.selector);
        rev.setPayout(address(rev)); // was accepted before the fix
        assertEq(rev.payout(), payout);

        // Settle still pays the real payout, and nothing is left behind in the contract.
        vm.warp(block.timestamp + HOLD);
        rev.settle(k);
        assertEq(token.balanceOf(address(rev)), 0, "nothing locked in the contract");
        assertEq(token.balanceOf(payout), 49.5e6);
    }

    function test_regression_L4_feeRecipientCannotBeTheContract() public {
        vm.prank(owner);
        vm.expectRevert(Reversa.SelfRecipient.selector);
        rev.setFee(FEE_BPS, address(rev));
        assertEq(rev.feeRecipient(), feeRecipient);
    }

    function test_regression_L4_constructorRejectsSelfRecipient() public {
        IERC20 t = IERC20(address(token));
        address next = vm.computeCreateAddress(address(this), vm.getNonce(address(this)));
        vm.expectRevert(Reversa.SelfRecipient.selector);
        new Reversa(t, owner, next, HOLD, FEE_BPS, feeRecipient);
        next = vm.computeCreateAddress(address(this), vm.getNonce(address(this)));
        vm.expectRevert(Reversa.SelfRecipient.selector);
        new Reversa(t, owner, payout, HOLD, FEE_BPS, next);
    }

    // ------------------------------------------------------------------
    // I-1: agentBudgetRemaining() reports budget for a revoked or expired agent.
    // ------------------------------------------------------------------
    function test_limitation_I1_budgetRemainingIgnoresRevokeAndExpiry() public {
        vm.startPrank(owner);
        rev.setAgent(agent, uint64(block.timestamp + 1 hours), 20e6, 50e6, 400e6);
        rev.revokeAgent();
        vm.stopPrank();
        assertEq(rev.agentBudgetRemaining(), 50e6, "revoked agent still shows 50");
        vm.prank(owner);
        rev.setAgent(agent, uint64(block.timestamp + 1 hours), 20e6, 50e6, 400e6);
        vm.warp(block.timestamp + 2 hours);
        assertEq(rev.agentBudgetRemaining(), 50e6, "expired agent still shows 50");
    }

    // I-2: setAgent(owner, ...) is accepted, but the owner is then never treated as the agent:
    //      the AgentSet event advertises limits that do not apply.
    function test_limitation_I2_agentEqualsOwner_limitsSilentlyIgnored() public {
        vm.prank(owner);
        rev.setAgent(owner, uint64(block.timestamp + 1 days), 1e6, 1e6, 1e6);
        bytes32 k = _pay(buyer, "o", 50e6);
        vm.prank(owner);
        rev.refund(k, 50e6, 0); // 50x the "per refund max"
        assertEq(rev.totalSpent(), 0);
    }

    // I-3: setAgent with an expiry in the past is accepted (agent is dead on arrival).
    function test_limitation_I3_setAgentPastExpiryAccepted() public {
        vm.prank(owner);
        rev.setAgent(agent, uint64(block.timestamp - 1), 20e6, 50e6, 400e6);
        bytes32 k = _pay(buyer, "o", 50e6);
        assertEq(rev.previewRefund(agent, k, 1), rev.CODE_AGENT_EXPIRED());
    }

    // I-4: the documented 2x window edge, confirmed: 2 x dailyBudget within 2 seconds.
    function test_limitation_I4_windowEdge_twoBudgetsInTwoSeconds() public {
        vm.prank(owner);
        rev.setAgent(agent, uint64(block.timestamp + 30 days), 50e6, 50e6, 400e6);
        bytes32 k1 = _pay(buyer, "o1", 50e6);
        vm.warp(block.timestamp + 24 hours - 1 - 1); // order paid just now has 300s hold
        bytes32 k2 = _pay(buyer2, "o2", 100e6);
        vm.prank(agent);
        rev.refund(k2, 50e6, 0); // last second of window 1
        vm.warp(block.timestamp + 2);
        vm.prank(agent);
        rev.refund(k2, 50e6, 0); // first seconds of window 2
        assertEq(rev.totalSpent(), 100e6);
        k1; // unused
    }

    // I-5: a stale preview. eth_call at block N says OK, tx mined at releaseAt says HoldWindowClosed.
    function test_limitation_I5_previewAtReleaseEdge() public {
        bytes32 k = _pay(buyer, "o", 50e6);
        vm.warp(block.timestamp + HOLD - 1);
        assertEq(rev.previewRefund(owner, k, 1), 0);
        vm.warp(block.timestamp + 1); // next block
        vm.prank(owner);
        vm.expectRevert(Reversa.HoldWindowClosed.selector);
        rev.refund(k, 1, 0);
    }

    // I-6: tokens sent straight to the contract (not via pay) cannot be recovered.
    function test_limitation_I6_strayTokensStuck() public {
        vm.prank(buyer);
        token.transfer(address(rev), 5e6);
        assertEq(token.balanceOf(address(rev)), 5e6); // no function can move these
    }
}
