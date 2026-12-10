// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Reversa} from "../src/Reversa.sol";
import {MockUSD8} from "../src/mocks/MockUSD8.sol";
import {Signing} from "./Signing.sol";

contract ReversaTest is Test {
    MockUSD8 token;
    Reversa rev;

    address owner = makeAddr("owner");
    address payout = makeAddr("payout");
    address feeRecipient = makeAddr("feeRecipient");
    address agent = makeAddr("agent");
    address stranger = makeAddr("stranger");
    address relayer = makeAddr("relayer");
    address buyer;
    uint256 buyerKey;
    address buyer2 = makeAddr("buyer2");

    uint32 constant HOLD = 300; // 5 minutes, the demo value
    uint16 constant FEE_BPS = 100; // 1%
    bytes32 constant ORDER = keccak256("order-1");
    uint256 constant PRICE = 50e6; // 50 tUSD8

    // Agent limits used in most tests.
    uint256 constant PER_REFUND = 20e6;
    uint256 constant DAILY = 30e6;
    uint256 constant TOTAL = 1_000e6; // high enough not to interfere unless a test lowers it
    uint64 expiry;

    function setUp() public {
        vm.warp(1_700_000_000);
        (buyer, buyerKey) = makeAddrAndKey("buyer");
        token = new MockUSD8();
        rev = new Reversa(IERC20(address(token)), owner, payout, HOLD, FEE_BPS, feeRecipient);
        token.mint(buyer, 1_000e6);
        token.mint(buyer2, 1_000e6);
        vm.prank(buyer);
        token.approve(address(rev), type(uint256).max);
        vm.prank(buyer2);
        token.approve(address(rev), type(uint256).max);
        expiry = uint64(block.timestamp + 7 days);
    }

    // ================================================================
    // Helpers
    // ================================================================

    function _pay(address who, bytes32 orderId, uint256 amount) internal returns (bytes32 key) {
        vm.prank(who);
        rev.pay(orderId, amount);
        return rev.orderKeyOf(who, orderId);
    }

    function _payDefault() internal returns (bytes32) {
        return _pay(buyer, ORDER, PRICE);
    }

    function _setAgent() internal {
        vm.prank(owner);
        rev.setAgent(agent, expiry, PER_REFUND, DAILY, TOTAL);
    }

    function _sign(bytes32 orderId, uint256 value, uint256 validBefore)
        internal
        view
        returns (uint8 v, bytes32 r, bytes32 s)
    {
        Signing.Auth memory a = Signing.Auth({
            from: buyer,
            to: address(rev),
            value: value,
            validAfter: 0,
            validBefore: validBefore,
            nonce: rev.authNonce(buyer, orderId)
        });
        return Signing.signReceive(vm, buyerKey, token.DOMAIN_SEPARATOR(), a);
    }

    function _selectorFor(uint8 code) internal pure returns (bytes4) {
        if (code == 1) return Reversa.NotAuthorized.selector;
        if (code == 2) return Reversa.AgentNotSet.selector;
        if (code == 3) return Reversa.AgentExpired.selector;
        if (code == 4) return Reversa.Paused.selector;
        if (code == 5) return Reversa.OrderNotFound.selector;
        if (code == 6) return Reversa.AlreadySettled.selector;
        if (code == 7) return Reversa.HoldWindowClosed.selector;
        if (code == 8) return Reversa.ZeroAmount.selector;
        if (code == 9) return Reversa.RefundExceedsPaid.selector;
        if (code == 10) return Reversa.PerRefundCapExceeded.selector;
        if (code == 11) return Reversa.DailyBudgetExceeded.selector;
        if (code == 12) return Reversa.TotalBudgetExceeded.selector;
        revert("unknown code");
    }

    /// Asserts previewRefund returns `code`, then that refund reverts with the matching error.
    function _expectRefundFails(address caller, bytes32 key, uint256 amount, uint8 code) internal {
        assertEq(rev.previewRefund(caller, key, amount), code, "preview code");
        vm.prank(caller);
        vm.expectRevert(_selectorFor(code));
        rev.refund(key, amount, 0);
    }

    // ================================================================
    // Constructor
    // ================================================================

    function test_constructor_initialState() public view {
        assertEq(address(rev.token()), address(token));
        assertEq(rev.owner(), owner);
        assertEq(rev.payout(), payout);
        assertEq(rev.holdSeconds(), HOLD);
        assertEq(rev.feeBps(), FEE_BPS);
        assertEq(rev.feeRecipient(), feeRecipient);
        assertFalse(rev.paused());
        assertEq(rev.agent(), address(0));
        assertFalse(rev.agentActive());
    }

    function test_constructor_rejectsZeroAddresses() public {
        IERC20 t = IERC20(address(token));
        vm.expectRevert(Reversa.ZeroAddress.selector);
        new Reversa(IERC20(address(0)), owner, payout, HOLD, FEE_BPS, feeRecipient);
        vm.expectRevert(Reversa.ZeroAddress.selector);
        new Reversa(t, address(0), payout, HOLD, FEE_BPS, feeRecipient);
        vm.expectRevert(Reversa.ZeroAddress.selector);
        new Reversa(t, owner, address(0), HOLD, FEE_BPS, feeRecipient);
        vm.expectRevert(Reversa.ZeroAddress.selector);
        new Reversa(t, owner, payout, HOLD, FEE_BPS, address(0));
    }

    function test_constructor_feeBounds() public {
        IERC20 t = IERC20(address(token));
        new Reversa(t, owner, payout, HOLD, 500, feeRecipient);
        vm.expectRevert(Reversa.FeeTooHigh.selector);
        new Reversa(t, owner, payout, HOLD, 501, feeRecipient);
    }

    function test_constructor_holdBounds() public {
        IERC20 t = IERC20(address(token));
        new Reversa(t, owner, payout, 60, FEE_BPS, feeRecipient);
        new Reversa(t, owner, payout, 30 days, FEE_BPS, feeRecipient);
        vm.expectRevert(Reversa.InvalidHoldSeconds.selector);
        new Reversa(t, owner, payout, 59, FEE_BPS, feeRecipient);
        vm.expectRevert(Reversa.InvalidHoldSeconds.selector);
        new Reversa(t, owner, payout, 30 days + 1, FEE_BPS, feeRecipient);
    }

    // ================================================================
    // Pay
    // ================================================================

    function test_pay_holdsFundsAndRecords() public {
        bytes32 key = rev.orderKeyOf(buyer, ORDER);
        vm.expectEmit(true, true, false, true, address(rev));
        emit Reversa.Paid(key, ORDER, buyer, PRICE);
        _payDefault();

        assertEq(token.balanceOf(address(rev)), PRICE);
        assertEq(token.balanceOf(payout), 0);
        Reversa.Order memory o = rev.orderOf(key);
        assertEq(o.payer, buyer);
        assertEq(o.amount, PRICE);
        assertEq(o.refunded, 0);
        assertEq(o.paidAt, block.timestamp);
        assertEq(o.releaseAt, block.timestamp + HOLD);
        assertFalse(o.settled);
        assertEq(uint8(rev.statusOf(key)), uint8(Reversa.Status.Held));
    }

    function test_pay_andPayWithAuthorization_createSameOrder() public {
        uint256 snap = vm.snapshotState();
        bytes32 key = _payDefault();
        Reversa.Order memory a = rev.orderOf(key);
        vm.revertToState(snap);

        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _sign(ORDER, PRICE, deadline);
        vm.prank(relayer);
        rev.payWithAuthorization(ORDER, buyer, PRICE, 0, deadline, v, r, s);
        Reversa.Order memory b = rev.orderOf(key);

        assertEq(keccak256(abi.encode(a)), keccak256(abi.encode(b)));
        assertEq(token.balanceOf(address(rev)), PRICE);
        assertEq(token.balanceOf(relayer), 0);
    }

    function test_pay_twiceReverts() public {
        _payDefault();
        vm.prank(buyer);
        vm.expectRevert(Reversa.AlreadyPaid.selector);
        rev.pay(ORDER, PRICE);
    }

    function test_pay_sameOrderIdDifferentPayerDoesNotCollide() public {
        bytes32 k1 = _pay(buyer, ORDER, PRICE);
        bytes32 k2 = _pay(buyer2, ORDER, 1); // "dust" front-run attempt no longer blocks anyone
        assertTrue(k1 != k2);
        assertEq(rev.orderOf(k1).amount, PRICE);
        assertEq(rev.orderOf(k2).amount, 1);
    }

    function test_pay_zeroAmountReverts() public {
        vm.prank(buyer);
        vm.expectRevert(Reversa.ZeroAmount.selector);
        rev.pay(ORDER, 0);
    }

    function test_pay_blockedWhilePaused() public {
        vm.prank(owner);
        rev.pause();
        vm.prank(buyer);
        vm.expectRevert(Reversa.Paused.selector);
        rev.pay(ORDER, PRICE);

        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _sign(ORDER, PRICE, deadline);
        vm.expectRevert(Reversa.Paused.selector);
        rev.payWithAuthorization(ORDER, buyer, PRICE, 0, deadline, v, r, s);
    }

    function test_payWithAuthorization_boundToOrder() public {
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _sign(ORDER, PRICE, deadline);
        vm.expectRevert(MockUSD8.InvalidSignature.selector);
        rev.payWithAuthorization(keccak256("order-2"), buyer, PRICE, 0, deadline, v, r, s);
    }

    function test_payWithAuthorization_cannotChangeAmount() public {
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _sign(ORDER, PRICE, deadline);
        vm.expectRevert(MockUSD8.InvalidSignature.selector);
        rev.payWithAuthorization(ORDER, buyer, PRICE + 1, 0, deadline, v, r, s);
    }

    function test_payWithAuthorization_cannotChangePayer() public {
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _sign(ORDER, PRICE, deadline);
        vm.expectRevert(MockUSD8.InvalidSignature.selector);
        rev.payWithAuthorization(ORDER, buyer2, PRICE, 0, deadline, v, r, s);
    }

    function test_payWithAuthorization_noReplay() public {
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _sign(ORDER, PRICE, deadline);
        rev.payWithAuthorization(ORDER, buyer, PRICE, 0, deadline, v, r, s);
        vm.expectRevert(Reversa.AlreadyPaid.selector);
        rev.payWithAuthorization(ORDER, buyer, PRICE, 0, deadline, v, r, s);
    }

    function test_setHoldSeconds_appliesToNewOrdersOnly() public {
        bytes32 k1 = _payDefault();
        vm.prank(owner);
        rev.setHoldSeconds(1 days);
        bytes32 k2 = _pay(buyer, keccak256("order-2"), PRICE);
        assertEq(rev.orderOf(k1).releaseAt, block.timestamp + HOLD);
        assertEq(rev.orderOf(k2).releaseAt, block.timestamp + 1 days);
    }

    // ================================================================
    // Refund: every error code (preview and real call agree)
    // ================================================================

    function test_refund_code1_notAuthorized() public {
        bytes32 key = _payDefault();
        _expectRefundFails(stranger, key, 1e6, 1);
        _expectRefundFails(buyer, key, 1e6, 1); // the payer cannot refund themselves
    }

    function test_refund_code1_noAgentConfigured() public {
        bytes32 key = _payDefault();
        _expectRefundFails(agent, key, 1e6, 1);
    }

    function test_refund_code2_revokedAgent() public {
        bytes32 key = _payDefault();
        _setAgent();
        vm.prank(owner);
        rev.revokeAgent();
        _expectRefundFails(agent, key, 1e6, 2);
    }

    function test_refund_code3_expiredAgent() public {
        bytes32 key = _payDefault();
        vm.prank(owner);
        rev.setAgent(agent, uint64(block.timestamp + 10), PER_REFUND, DAILY, TOTAL);
        vm.warp(block.timestamp + 10);
        _expectRefundFails(agent, key, 1e6, 3);
    }

    function test_refund_code4_pausedBlocksAgentNotOwner() public {
        bytes32 key = _payDefault();
        _setAgent();
        vm.prank(owner);
        rev.pause();
        _expectRefundFails(agent, key, 1e6, 4);

        assertEq(rev.previewRefund(owner, key, 1e6), 0);
        vm.prank(owner);
        rev.refund(key, 1e6, 1);
        assertEq(rev.orderOf(key).refunded, 1e6);
    }

    function test_refund_code5_orderNotFound() public {
        _setAgent();
        _expectRefundFails(owner, keccak256("nope"), 1e6, 5);
        _expectRefundFails(agent, keccak256("nope"), 1e6, 5);
    }

    function test_refund_code6_alreadySettled() public {
        bytes32 key = _payDefault();
        vm.warp(block.timestamp + HOLD);
        rev.settle(key);
        _expectRefundFails(owner, key, 1e6, 6);
    }

    function test_refund_code7_holdWindowClosed() public {
        bytes32 key = _payDefault();
        _setAgent();
        vm.warp(block.timestamp + HOLD);
        _expectRefundFails(owner, key, 1e6, 7);
        _expectRefundFails(agent, key, 1e6, 7);
    }

    function test_refund_code8_zeroAmount() public {
        bytes32 key = _payDefault();
        _expectRefundFails(owner, key, 0, 8);
    }

    function test_refund_code9_exceedsPaid() public {
        bytes32 key = _payDefault();
        _expectRefundFails(owner, key, PRICE + 1, 9);
        vm.prank(owner);
        rev.refund(key, 40e6, 0);
        _expectRefundFails(owner, key, 10e6 + 1, 9);
    }

    function test_refund_code10_perRefundCap() public {
        bytes32 key = _payDefault();
        _setAgent();
        _expectRefundFails(agent, key, PER_REFUND + 1, 10);
        // The owner is exempt from the agent cap.
        assertEq(rev.previewRefund(owner, key, PER_REFUND + 1), 0);
    }

    function test_refund_code11_dailyBudget() public {
        bytes32 key = _payDefault();
        _setAgent();
        vm.startPrank(agent);
        rev.refund(key, 10e6, 3);
        rev.refund(key, 10e6, 3);
        rev.refund(key, 10e6, 3); // 30e6 = DAILY
        vm.stopPrank();
        assertEq(rev.agentBudgetRemaining(), 0);
        _expectRefundFails(agent, key, 1, 11);
    }

    function test_refund_code12_totalBudget() public {
        vm.prank(owner);
        rev.setHoldSeconds(10 days); // keep the order refundable across several windows
        bytes32 key = _pay(buyer, ORDER, 200e6);
        vm.prank(owner);
        rev.setAgent(agent, uint64(block.timestamp + 30 days), PER_REFUND, DAILY, 50e6);

        vm.prank(agent);
        rev.refund(key, 20e6, 0);
        vm.prank(agent);
        rev.refund(key, 10e6, 0); // window 30/30, lifetime 30/50
        _expectRefundFails(agent, key, 1, 11); // the daily limit is hit first

        vm.warp(block.timestamp + 24 hours);
        assertEq(rev.agentBudgetRemaining(), 20e6); // daily has 30 left, lifetime 20 → 20
        vm.prank(agent);
        rev.refund(key, 20e6, 0); // lifetime 50/50
        assertEq(rev.totalSpent(), 50e6);
        assertEq(rev.agentBudgetRemaining(), 0);
        _expectRefundFails(agent, key, 1, 12); // window 20/30 still has room; lifetime is full
    }

    function test_refund_code12_newWindowDoesNotRefillLifetime() public {
        vm.prank(owner);
        rev.setHoldSeconds(10 days);
        bytes32 key = _pay(buyer, ORDER, 200e6);
        vm.prank(owner);
        rev.setAgent(agent, uint64(block.timestamp + 30 days), PER_REFUND, DAILY, 25e6);
        vm.prank(agent);
        rev.refund(key, 20e6, 0);
        vm.prank(agent);
        rev.refund(key, 5e6, 0); // lifetime 25/25, window 25/30
        _expectRefundFails(agent, key, 1, 12);

        vm.warp(block.timestamp + 24 hours);
        assertEq(rev.agentBudgetRemaining(), 0);
        _expectRefundFails(agent, key, 1, 12);

        // The owner is exempt.
        vm.prank(owner);
        rev.refund(key, 1e6, 0);

        // setAgent starts a fresh lifetime budget.
        vm.prank(owner);
        rev.setAgent(agent, uint64(block.timestamp + 30 days), PER_REFUND, DAILY, 25e6);
        assertEq(rev.totalSpent(), 0);
        vm.prank(agent);
        rev.refund(key, 1e6, 0);
        assertEq(rev.totalSpent(), 1e6);
    }

    function test_refund_limitOrder_perRefundThenDailyThenTotal() public {
        bytes32 key = _payDefault();
        vm.prank(owner);
        rev.setAgent(agent, expiry, PER_REFUND, DAILY, 5e6);
        _expectRefundFails(agent, key, 21e6, 10); // over per-refund (20) and lifetime (5)
        _expectRefundFails(agent, key, 10e6, 12); // fits per-refund and daily, not lifetime
        vm.prank(agent);
        rev.refund(key, 5e6, 0);
        _expectRefundFails(agent, key, 1, 12);
    }

    function test_agentBudgetRemaining_isMinOfDailyAndTotal() public {
        vm.prank(owner);
        rev.setAgent(agent, expiry, PER_REFUND, DAILY, 12e6);
        assertEq(rev.agentBudgetRemaining(), 12e6);
        vm.prank(owner);
        rev.setAgent(agent, expiry, PER_REFUND, DAILY, 100e6);
        assertEq(rev.agentBudgetRemaining(), DAILY);
    }

    function test_authNonce_bindsContractPayerAndOrder() public {
        Reversa other = new Reversa(IERC20(address(token)), owner, payout, HOLD, FEE_BPS, feeRecipient);
        bytes32 n = rev.authNonce(buyer, ORDER);
        assertEq(n, keccak256(abi.encode(address(rev), buyer, ORDER)));
        assertTrue(n != other.authNonce(buyer, ORDER));
        assertTrue(n != rev.authNonce(buyer2, ORDER));
        assertTrue(n != rev.authNonce(buyer, keccak256("order-2")));
        assertTrue(n != rev.orderKeyOf(buyer, ORDER));
    }

    /// The reason for decision 2: a redeploy that reuses an orderId no longer hits a used nonce.
    function test_payWithAuthorization_sameOrderIdOnAnotherDeploymentWorks() public {
        Reversa other = new Reversa(IERC20(address(token)), owner, payout, HOLD, FEE_BPS, feeRecipient);
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _sign(ORDER, PRICE, deadline);
        rev.payWithAuthorization(ORDER, buyer, PRICE, 0, deadline, v, r, s);

        Signing.Auth memory a = Signing.Auth({
            from: buyer,
            to: address(other),
            value: PRICE,
            validAfter: 0,
            validBefore: deadline,
            nonce: other.authNonce(buyer, ORDER)
        });
        (v, r, s) = Signing.signReceive(vm, buyerKey, token.DOMAIN_SEPARATOR(), a);
        other.payWithAuthorization(ORDER, buyer, PRICE, 0, deadline, v, r, s);
        assertEq(token.balanceOf(address(other)), PRICE);
    }

    function test_payWithAuthorization_signatureForOtherDeploymentFails() public {
        Reversa other = new Reversa(IERC20(address(token)), owner, payout, HOLD, FEE_BPS, feeRecipient);
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _sign(ORDER, PRICE, deadline); // signed for `rev`
        vm.expectRevert(MockUSD8.InvalidSignature.selector);
        other.payWithAuthorization(ORDER, buyer, PRICE, 0, deadline, v, r, s);
    }

    // Check order: the first failing rule names the error.
    function test_refund_checkOrder() public {
        bytes32 key = _payDefault();
        _setAgent();
        vm.startPrank(owner);
        rev.pause();
        rev.revokeAgent();
        vm.stopPrank();
        vm.warp(expiry + 1);
        // Stranger + missing order → NotAuthorized, not OrderNotFound.
        assertEq(rev.previewRefund(stranger, keccak256("nope"), 0), 1);
        // Revoked + expired + paused → AgentNotSet.
        assertEq(rev.previewRefund(agent, key, 0), 2);
        vm.prank(owner);
        rev.setAgent(agent, uint64(block.timestamp), PER_REFUND, DAILY, TOTAL);
        // Expired + paused → AgentExpired.
        assertEq(rev.previewRefund(agent, key, 0), 3);
        // Owner: closed window beats zero amount.
        assertEq(rev.previewRefund(owner, key, 0), 7);
    }

    // ================================================================
    // Refund: behaviour
    // ================================================================

    function test_refund_fullByOwner() public {
        bytes32 key = _payDefault();
        uint256 before = token.balanceOf(buyer);
        vm.expectEmit(true, true, true, true, address(rev));
        emit Reversa.Refunded(key, buyer, PRICE, 1, owner);
        vm.prank(owner);
        rev.refund(key, PRICE, 1);
        assertEq(token.balanceOf(buyer), before + PRICE);
        assertEq(token.balanceOf(address(rev)), 0);
        assertEq(uint8(rev.statusOf(key)), uint8(Reversa.Status.Refunded));
    }

    function test_refund_partialsAddUp() public {
        bytes32 key = _payDefault();
        uint256 before = token.balanceOf(buyer);
        vm.startPrank(owner);
        rev.refund(key, 10e6, 2);
        assertEq(uint8(rev.statusOf(key)), uint8(Reversa.Status.PartiallyRefunded));
        rev.refund(key, 15e6, 2);
        rev.refund(key, 25e6, 2);
        vm.stopPrank();
        assertEq(rev.orderOf(key).refunded, PRICE);
        assertEq(token.balanceOf(buyer), before + PRICE);
        assertEq(uint8(rev.statusOf(key)), uint8(Reversa.Status.Refunded));
        _expectRefundFails(owner, key, 1, 9);
    }

    function test_refund_agentAfterPartialOwnerRefund() public {
        bytes32 key = _payDefault();
        _setAgent();
        vm.prank(owner);
        rev.refund(key, 35e6, 0);
        // 15e6 left, below the agent's caps.
        _expectRefundFails(agent, key, 15e6 + 1, 9);
        vm.prank(agent);
        rev.refund(key, 15e6, 4);
        assertEq(rev.orderOf(key).refunded, PRICE);
        assertEq(rev.windowSpent(), 15e6);
    }

    function test_refund_ownerDoesNotUseAgentBudget() public {
        bytes32 key = _payDefault();
        _setAgent();
        vm.prank(owner);
        rev.refund(key, 40e6, 0);
        assertEq(rev.windowSpent(), 0);
        assertEq(rev.agentBudgetRemaining(), DAILY);
    }

    function test_agent_manySmallRefundsCannotExceedBudget() public {
        _setAgent();
        // Three separate orders; the budget is shared across them.
        bytes32 k1 = _pay(buyer, keccak256("a"), 20e6);
        bytes32 k2 = _pay(buyer, keccak256("b"), 20e6);
        bytes32 k3 = _pay(buyer2, keccak256("c"), 20e6);
        vm.startPrank(agent);
        for (uint256 i = 0; i < 10; i++) {
            rev.refund(k1, 1e6, 5);
            rev.refund(k2, 1e6, 5);
        }
        rev.refund(k3, 10e6, 5); // total 30e6
        vm.stopPrank();
        _expectRefundFails(agent, k3, 1, 11);
        assertEq(rev.windowSpent(), DAILY);
    }

    function test_agent_windowResetsAfter24h() public {
        _setAgent();
        vm.prank(owner);
        rev.setHoldSeconds(3 days); // keep the orders refundable across the reset
        bytes32 key = _pay(buyer, keccak256("long"), 100e6);
        uint256 start = block.timestamp;

        vm.startPrank(agent);
        rev.refund(key, 20e6, 0);
        rev.refund(key, 10e6, 0);
        vm.stopPrank();
        _expectRefundFails(agent, key, 1, 11);

        vm.warp(start + 24 hours - 1);
        _expectRefundFails(agent, key, 1, 11);
        assertEq(rev.agentBudgetRemaining(), 0);

        vm.warp(start + 24 hours);
        assertEq(rev.agentBudgetRemaining(), DAILY);
        vm.prank(agent);
        rev.refund(key, 5e6, 0);
        assertEq(rev.windowStart(), block.timestamp);
        assertEq(rev.windowSpent(), 5e6);
        assertEq(rev.agentBudgetRemaining(), DAILY - 5e6);
    }

    function test_setAgent_resetsWindow() public {
        bytes32 key = _payDefault();
        _setAgent();
        vm.prank(agent);
        rev.refund(key, 20e6, 0);
        assertEq(rev.agentBudgetRemaining(), 10e6);
        vm.warp(block.timestamp + 1);
        _setAgent();
        assertEq(rev.windowSpent(), 0);
        assertEq(rev.windowStart(), block.timestamp);
        assertEq(rev.agentBudgetRemaining(), DAILY);
    }

    function test_revokeAgent_takesEffectImmediately_andSetAgentRestores() public {
        bytes32 key = _payDefault();
        _setAgent();
        vm.prank(owner);
        rev.revokeAgent();
        assertFalse(rev.agentActive());
        assertEq(rev.agent(), agent); // kept for the record
        _expectRefundFails(agent, key, 1e6, 2);
        _setAgent();
        vm.prank(agent);
        rev.refund(key, 1e6, 0);
    }

    function test_agent_replacedAgentLosesAccess() public {
        bytes32 key = _payDefault();
        _setAgent();
        address agent2 = makeAddr("agent2");
        vm.prank(owner);
        rev.setAgent(agent2, expiry, PER_REFUND, DAILY, TOTAL);
        _expectRefundFails(agent, key, 1e6, 1);
        vm.prank(agent2);
        rev.refund(key, 1e6, 0);
    }

    function test_agent_cannotCallOwnerFunctions() public {
        _setAgent();
        vm.startPrank(agent);
        vm.expectRevert(Reversa.NotAuthorized.selector);
        rev.setAgent(agent, type(uint64).max, type(uint256).max, type(uint256).max, type(uint256).max);
        vm.expectRevert(Reversa.NotAuthorized.selector);
        rev.revokeAgent();
        vm.expectRevert(Reversa.NotAuthorized.selector);
        rev.setHoldSeconds(60);
        vm.expectRevert(Reversa.NotAuthorized.selector);
        rev.setFee(500, agent);
        vm.expectRevert(Reversa.NotAuthorized.selector);
        rev.setPayout(agent);
        vm.expectRevert(Reversa.NotAuthorized.selector);
        rev.pause();
        vm.expectRevert(Reversa.NotAuthorized.selector);
        rev.unpause();
        vm.stopPrank();
    }

    /// A refund changes exactly two balances: the contract's (down) and the payer's (up).
    /// No caller, payout, fee recipient or random address ever receives refund money.
    function testFuzz_refund_onlyPayerReceives(uint256 amount, bool byAgent, address watcher) public {
        vm.assume(watcher != buyer && watcher != address(rev));
        bytes32 key = _payDefault();
        _setAgent();
        address caller = byAgent ? agent : owner;
        amount = bound(amount, 1, byAgent ? PER_REFUND : PRICE);

        uint256 buyerBefore = token.balanceOf(buyer);
        uint256 revBefore = token.balanceOf(address(rev));
        uint256 watcherBefore = token.balanceOf(watcher);
        uint256 callerBefore = token.balanceOf(caller);

        vm.prank(caller);
        rev.refund(key, amount, 0);

        assertEq(token.balanceOf(buyer), buyerBefore + amount);
        assertEq(token.balanceOf(address(rev)), revBefore - amount);
        assertEq(token.balanceOf(watcher), watcherBefore);
        assertEq(token.balanceOf(caller), callerBefore);
        assertEq(token.balanceOf(payout), 0);
        assertEq(token.balanceOf(feeRecipient), 0);
    }

    /// previewRefund always predicts the real call: same code on failure, 0 on success.
    /// Covers (audit T-2): revoked agent, paused, expired agent (expiry fuzzed), already-settled
    /// order, and the 24h window reset (long hold + up to 3 days elapsed, after the agent has
    /// spent, so a refusal can turn into OK or into a different code once the window resets).
    /// forge-config: default.fuzz.runs = 1024
    function testFuzz_previewMatchesRefund(
        uint8 who,
        uint256 amount,
        uint256 elapsed,
        uint256 priorRefund,
        uint256 expiryOffset,
        uint8 flags
    ) public {
        // flags: bits 0+6 pause (1/4), bits 1+7 revoke (1/4), bits 2+6+7 missing order (1/8),
        //        bit 3 agent spends first, bit 4 long hold (2 days), bit 5 without bit 4: settle first.
        bytes32 key = _previewScenario(priorRefund, expiryOffset, flags);
        // Long hold: up to 3 days (window reset, expiry). Short hold: up to 2 x hold (both sides of it).
        vm.warp(block.timestamp + bound(elapsed, 0, flags & 16 != 0 ? 3 days : 2 * HOLD));
        // Two thirds of the time in the agent's range, where codes 8, 10, 11 and 12 live.
        amount = amount % 3 == 0 ? bound(amount, 0, PRICE + 1) : bound(amount, 0, PER_REFUND + 1e6);
        if (flags & 0xC4 == 0xC4) key = keccak256("missing");
        address caller = [owner, agent, agent, stranger][who % 4];

        uint8 code = rev.previewRefund(caller, key, amount);
        vm.prank(caller);
        if (code == 0) {
            rev.refund(key, amount, 0);
        } else {
            vm.expectRevert(_selectorFor(code));
            rev.refund(key, amount, 0);
        }
    }

    function _previewScenario(uint256 priorRefund, uint256 expiryOffset, uint8 flags)
        internal
        returns (bytes32 key)
    {
        if (flags & 16 != 0) {
            vm.prank(owner);
            rev.setHoldSeconds(2 days); // the order outlives a 24h budget window
        }
        key = _payDefault();
        // Lifetime budget (25) below the daily one (30), so code 12 is reachable too.
        vm.prank(owner);
        rev.setAgent(agent, uint64(block.timestamp + bound(expiryOffset, 1, 3 days)), PER_REFUND, DAILY, 25e6);
        if (flags & 8 != 0) {
            vm.prank(agent);
            rev.refund(key, 15e6, 0); // window 15/30, lifetime 15/25
        }
        // Half the time no earlier owner refund, so the order still has room for the agent.
        priorRefund = priorRefund % 2 == 0 ? 0 : bound(priorRefund, 0, PRICE - rev.orderOf(key).refunded);
        if (priorRefund > 0) {
            vm.prank(owner);
            rev.refund(key, priorRefund, 0);
        }
        if (flags & 0x30 == 0x20) {
            Reversa.Order memory o = rev.orderOf(key);
            vm.warp(o.releaseAt);
            if (o.amount > o.refunded) rev.settle(key);
        }
        vm.startPrank(owner);
        if (flags & 0x41 == 0x41) rev.pause();
        if (flags & 0x82 == 0x82) rev.revokeAgent();
        vm.stopPrank();
    }

    // ================================================================
    // Settle
    // ================================================================

    function test_settle_beforeWindowReverts() public {
        bytes32 key = _payDefault();
        vm.warp(block.timestamp + HOLD - 1);
        vm.expectRevert(Reversa.HoldWindowOpen.selector);
        rev.settle(key);
    }

    function test_settle_missingOrderReverts() public {
        vm.expectRevert(Reversa.OrderNotFound.selector);
        rev.settle(keccak256("nope"));
    }

    function test_settle_fullAmountByAnyone() public {
        bytes32 key = _payDefault();
        vm.warp(block.timestamp + HOLD);
        uint256 fee = PRICE * FEE_BPS / 10_000; // 0.5 tUSD8
        vm.expectEmit(true, false, false, true, address(rev));
        emit Reversa.Settled(key, PRICE - fee, fee);
        vm.prank(stranger);
        rev.settle(key);
        assertEq(token.balanceOf(payout), PRICE - fee);
        assertEq(token.balanceOf(feeRecipient), fee);
        assertEq(token.balanceOf(address(rev)), 0);
        assertEq(token.balanceOf(stranger), 0);
        assertEq(uint8(rev.statusOf(key)), uint8(Reversa.Status.Settled));
    }

    function test_settle_afterPartialRefundPaysRemainder() public {
        bytes32 key = _payDefault();
        vm.prank(owner);
        rev.refund(key, 20e6, 1);
        vm.warp(block.timestamp + HOLD);
        rev.settle(key);
        uint256 net = 30e6;
        uint256 fee = net * FEE_BPS / 10_000; // 0.3 tUSD8
        assertEq(fee, 300_000);
        assertEq(token.balanceOf(payout), net - fee);
        assertEq(token.balanceOf(feeRecipient), fee);
        assertEq(token.balanceOf(address(rev)), 0);
    }

    function test_settle_twiceReverts() public {
        bytes32 key = _payDefault();
        vm.warp(block.timestamp + HOLD);
        rev.settle(key);
        vm.expectRevert(Reversa.AlreadySettled.selector);
        rev.settle(key);
    }

    function test_settle_fullyRefundedReverts() public {
        bytes32 key = _payDefault();
        vm.prank(owner);
        rev.refund(key, PRICE, 0);
        vm.warp(block.timestamp + HOLD);
        vm.expectRevert(Reversa.NothingToSettle.selector);
        rev.settle(key);
        assertFalse(rev.orderOf(key).settled);
        assertEq(uint8(rev.statusOf(key)), uint8(Reversa.Status.Refunded));
    }

    function test_settle_zeroFee() public {
        vm.prank(owner);
        rev.setFee(0, feeRecipient);
        bytes32 key = _payDefault();
        vm.warp(block.timestamp + HOLD);
        rev.settle(key);
        assertEq(token.balanceOf(payout), PRICE);
        assertEq(token.balanceOf(feeRecipient), 0);
    }

    function test_settle_worksWhilePaused() public {
        bytes32 key = _payDefault();
        vm.prank(owner);
        rev.pause();
        vm.warp(block.timestamp + HOLD);
        rev.settle(key);
        assertTrue(rev.orderOf(key).settled);
    }

    function test_settle_usesCurrentPayout() public {
        bytes32 key = _payDefault();
        address payout2 = makeAddr("payout2");
        vm.prank(owner);
        rev.setPayout(payout2);
        vm.warp(block.timestamp + HOLD);
        rev.settle(key);
        assertGt(token.balanceOf(payout2), 0);
        assertEq(token.balanceOf(payout), 0);
    }

    function testFuzz_settle_feeAtMost5Percent(uint256 amount, uint16 bps) public {
        amount = bound(amount, 1, 1_000e6);
        bps = uint16(bound(bps, 0, 500));
        vm.prank(owner);
        rev.setFee(bps, feeRecipient);
        bytes32 key = _pay(buyer, ORDER, amount);
        vm.warp(block.timestamp + HOLD);
        rev.settle(key);
        uint256 fee = token.balanceOf(feeRecipient);
        assertLe(fee * 10_000, amount * 500);
        assertEq(fee + token.balanceOf(payout), amount);
    }

    // ================================================================
    // Status and views
    // ================================================================

    function test_statusOf_none() public view {
        assertEq(uint8(rev.statusOf(keccak256("nope"))), uint8(Reversa.Status.None));
    }

    function test_agentBudgetRemaining_noAgent() public view {
        // No agent set: budget is 0 and the (zero) window has long expired.
        assertEq(rev.agentBudgetRemaining(), 0);
    }

    // ================================================================
    // Owner setters
    // ================================================================

    function test_setters_byOwner() public {
        address p2 = makeAddr("p2");
        address f2 = makeAddr("f2");
        vm.startPrank(owner);
        vm.expectEmit(false, false, false, true, address(rev));
        emit Reversa.ConfigChanged(p2, HOLD, FEE_BPS, feeRecipient);
        rev.setPayout(p2);
        rev.setFee(500, f2);
        rev.setHoldSeconds(60);
        vm.expectEmit(false, false, false, true, address(rev));
        emit Reversa.PausedSet(true);
        rev.pause();
        rev.unpause();
        vm.stopPrank();
        assertEq(rev.payout(), p2);
        assertEq(rev.feeBps(), 500);
        assertEq(rev.feeRecipient(), f2);
        assertEq(rev.holdSeconds(), 60);
        assertFalse(rev.paused());
    }

    // Audit L-4: payout or fee recipient = this contract would lock settled money for good.
    function test_setPayout_rejectsSelf() public {
        vm.prank(owner);
        vm.expectRevert(Reversa.SelfRecipient.selector);
        rev.setPayout(address(rev));
        assertEq(rev.payout(), payout);
    }

    function test_setFee_rejectsSelfRecipient() public {
        vm.prank(owner);
        vm.expectRevert(Reversa.SelfRecipient.selector);
        rev.setFee(100, address(rev));
        assertEq(rev.feeRecipient(), feeRecipient);
    }

    function test_constructor_rejectsSelfRecipient() public {
        IERC20 t = IERC20(address(token));
        // The address the next `new Reversa(...)` from this test contract will get.
        address next = vm.computeCreateAddress(address(this), vm.getNonce(address(this)));
        vm.expectRevert(Reversa.SelfRecipient.selector);
        new Reversa(t, owner, next, HOLD, FEE_BPS, feeRecipient);

        next = vm.computeCreateAddress(address(this), vm.getNonce(address(this)));
        vm.expectRevert(Reversa.SelfRecipient.selector);
        new Reversa(t, owner, payout, HOLD, FEE_BPS, next);

        // Sanity: the prediction is right (a valid deploy lands exactly there).
        next = vm.computeCreateAddress(address(this), vm.getNonce(address(this)));
        assertEq(address(new Reversa(t, owner, payout, HOLD, FEE_BPS, feeRecipient)), next);
    }

    function test_setters_validation() public {
        vm.startPrank(owner);
        vm.expectRevert(Reversa.ZeroAddress.selector);
        rev.setPayout(address(0));
        vm.expectRevert(Reversa.ZeroAddress.selector);
        rev.setFee(100, address(0));
        vm.expectRevert(Reversa.FeeTooHigh.selector);
        rev.setFee(501, feeRecipient);
        vm.expectRevert(Reversa.InvalidHoldSeconds.selector);
        rev.setHoldSeconds(59);
        vm.expectRevert(Reversa.InvalidHoldSeconds.selector);
        rev.setHoldSeconds(30 days + 1);
        vm.expectRevert(Reversa.ZeroAddress.selector);
        rev.setAgent(address(0), expiry, PER_REFUND, DAILY, TOTAL);
        vm.stopPrank();
    }

    function test_setAgent_emits() public {
        vm.expectEmit(true, false, false, true, address(rev));
        emit Reversa.AgentSet(agent, expiry, PER_REFUND, DAILY, TOTAL);
        _setAgent();
        vm.expectEmit(true, false, false, true, address(rev));
        emit Reversa.AgentRevoked(agent);
        vm.prank(owner);
        rev.revokeAgent();
    }

    function test_strangerCannotCallOwnerFunctions() public {
        vm.startPrank(stranger);
        vm.expectRevert(Reversa.NotAuthorized.selector);
        rev.setAgent(stranger, expiry, 1, 1, 1);
        vm.expectRevert(Reversa.NotAuthorized.selector);
        rev.pause();
        vm.expectRevert(Reversa.NotAuthorized.selector);
        rev.setPayout(stranger);
        vm.stopPrank();
    }
}
