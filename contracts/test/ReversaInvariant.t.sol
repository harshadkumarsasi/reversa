// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Reversa} from "../src/Reversa.sol";
import {MockUSD8} from "../src/mocks/MockUSD8.sol";
import {Signing} from "./Signing.sol";

/// @dev MockUSD8 that writes down every transfer leaving one watched address (the Reversa
///      contract). The handler reads this log after each call to see where money really went.
contract RecordingUSD8 is MockUSD8 {
    struct Out {
        address to;
        uint256 value;
    }

    address public watched;
    Out[] internal _log;

    function watch(address a) external {
        watched = a;
    }

    function clearLog() external {
        delete _log;
    }

    function logLength() external view returns (uint256) {
        return _log.length;
    }

    function logAt(uint256 i) external view returns (address to, uint256 value) {
        return (_log[i].to, _log[i].value);
    }

    function _update(address from, address to, uint256 value) internal override {
        if (from == watched && from != address(0)) _log.push(Out(to, value));
        super._update(from, to, value);
    }
}

/// @dev Drives Reversa with random sequences of real user actions and keeps "ghost" totals
///      that the invariants compare against the contract's state and the token's balances.
contract ReversaHandler is Test {
    RecordingUSD8 public token;
    Reversa public rev;

    address public owner;
    address public agent = makeAddr("inv-agent");
    address public relayer = makeAddr("inv-relayer");
    address public stranger = makeAddr("inv-stranger");
    address public payout;
    address public feeRecipient;

    address[3] public payers;
    uint256[3] internal payerKeys;
    uint256 public constant START_BALANCE = 1_000_000e6;

    bytes32[] public keys;
    mapping(bytes32 => uint256) public refundedAtSettle;
    mapping(bytes32 => bool) public settledSeen;

    // Money ghosts.
    uint256 public ghostIn;
    uint256 public ghostRefunded;
    uint256 public ghostToMerchant;
    uint256 public ghostFees;
    uint256 public ghostSettledNet;
    mapping(address => uint256) public ghostPaidBy;
    mapping(address => uint256) public ghostRefundedTo;

    // Violation counters: every invariant expects these to stay 0.
    uint256 public badRefundRecipient; // a refund moved money anywhere but to the payer
    uint256 public badUnauthorizedRefund; // a stranger/payer managed to refund
    uint256 public badRefundOnSettled; // a settled order got refunded
    uint256 public badSettleTransfers; // settle paid someone other than payout / feeRecipient
    uint256 public badFee; // a single settle charged more than 5%
    uint256 public badAuthReuse; // a signature paid a second order or was replayed

    // Agent budget-window ghost: our own sum of agent refunds in the contract's current window.
    uint256 public ghostWindowStart;
    uint256 public ghostWindowSpent;
    uint256 public ghostAgentTotal;

    // Call counters, to show the campaign actually exercised each path.
    mapping(bytes32 => uint256) public calls;

    constructor(RecordingUSD8 token_, Reversa rev_) {
        token = token_;
        rev = rev_;
        owner = rev.owner();
        payout = rev.payout();
        feeRecipient = rev.feeRecipient();
        for (uint256 i = 0; i < 3; i++) {
            (payers[i], payerKeys[i]) = makeAddrAndKey(string(abi.encodePacked("inv-payer-", vm.toString(i))));
            token.mint(payers[i], START_BALANCE);
            vm.prank(payers[i]);
            token.approve(address(rev), type(uint256).max);
        }
        vm.prank(owner);
        rev.setAgent(agent, uint64(block.timestamp + 30 days), 20e6, 50e6, 400e6);
        ghostWindowStart = rev.windowStart();
    }

    function keysLength() external view returns (uint256) {
        return keys.length;
    }

    // ------------------------------------------------------------ payments

    function pay(uint256 payerSeed, uint256 orderSeed, uint256 amount) external {
        uint256 i = payerSeed % 3;
        bytes32 orderId = bytes32(orderSeed % 40); // small id space so duplicates get tried
        amount = bound(amount, 1, 100e6);
        vm.prank(payers[i]);
        try rev.pay(orderId, amount) {
            _recordPaid(payers[i], orderId, amount);
            calls["pay"]++;
        } catch {}
    }

    function payGasless(uint256 payerSeed, uint256 orderSeed, uint256 amount) external {
        uint256 i = payerSeed % 3;
        bytes32 orderId = bytes32(orderSeed % 40);
        amount = bound(amount, 1, 100e6);
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = Signing.signReceive(
            vm,
            payerKeys[i],
            token.DOMAIN_SEPARATOR(),
            Signing.Auth(payers[i], address(rev), amount, 0, deadline, rev.authNonce(payers[i], orderId))
        );
        vm.prank(relayer);
        try rev.payWithAuthorization(orderId, payers[i], amount, 0, deadline, v, r, s) {
            _recordPaid(payers[i], orderId, amount);
            calls["payGasless"]++;
        } catch {
            return;
        }

        // Invariant 6: the same signature must not pay a different order, nor be replayed.
        vm.prank(relayer);
        try rev.payWithAuthorization(bytes32(uint256(orderId) + 40), payers[i], amount, 0, deadline, v, r, s) {
            badAuthReuse++;
        } catch {}
        vm.prank(relayer);
        try rev.payWithAuthorization(orderId, payers[i], amount, 0, deadline, v, r, s) {
            badAuthReuse++;
        } catch {}
    }

    function _recordPaid(address payer, bytes32 orderId, uint256 amount) internal {
        keys.push(rev.orderKeyOf(payer, orderId));
        ghostIn += amount;
        ghostPaidBy[payer] += amount;
    }

    // ------------------------------------------------------------ refunds

    function refund(uint256 callerSeed, uint256 keySeed, uint256 amount, uint8 reason) external {
        if (keys.length == 0) return;
        // Mostly recent orders (likely still on hold), sometimes any order (likely closed/settled).
        uint256 pick = keySeed % 4 == 0 ? keySeed % keys.length : keys.length - 1 - (keySeed % _min(keys.length, 3));
        bytes32 key = keys[pick];
        Reversa.Order memory o = rev.orderOf(key);
        uint256 c = callerSeed % 10; // 0-3 owner, 4-7 agent, 8 stranger, 9 payer
        c = c < 4 ? 0 : c < 8 ? 1 : c - 6;
        uint256 maxAmount = o.amount - o.refunded + 1; // one above what is left: tests the edge
        // For the agent, half the time stay near its per-refund cap so successful refunds happen.
        if (c == 1 && amount % 2 == 0) maxAmount = _min(maxAmount, rev.perRefundMax() + 1);
        amount = bound(amount, 0, maxAmount);

        address caller = c == 0 ? owner : c == 1 ? agent : c == 2 ? stranger : o.payer;
        _tryRefund(caller, key, o, amount, reason);
    }

    /// Agent refund on the newest order with an amount around its per-refund cap, so the
    /// budget logic gets real traffic (the generic `refund` mostly hits closed or paused cases).
    function agentRefund(uint256 amount, uint8 reason) external {
        if (keys.length == 0) return;
        bytes32 key = keys[keys.length - 1];
        Reversa.Order memory o = rev.orderOf(key);
        amount = bound(amount, 1, _min(o.amount - o.refunded + 1, rev.perRefundMax() + 1));
        _tryRefund(agent, key, o, amount, reason);
    }

    function _tryRefund(address caller, bytes32 key, Reversa.Order memory o, uint256 amount, uint8 reason)
        internal
    {
        token.clearLog();
        vm.prank(caller);
        try rev.refund(key, amount, reason) {
            calls[caller == owner ? bytes32("refundOwner") : bytes32("refundAgent")]++;
            if (caller != owner && caller != agent) badUnauthorizedRefund++;
            if (o.settled) badRefundOnSettled++;

            // Exactly one transfer out of Reversa: `amount` to the order's payer.
            if (token.logLength() != 1) {
                badRefundRecipient++;
            } else {
                (address to, uint256 value) = token.logAt(0);
                if (to != o.payer || value != amount) badRefundRecipient++;
            }

            ghostRefunded += amount;
            ghostRefundedTo[o.payer] += amount;
            if (caller == agent && caller != owner) _trackAgentSpend(amount);
        } catch {}
    }

    function _min(uint256 a, uint256 b) internal pure returns (uint256) {
        return a < b ? a : b;
    }

    function _trackAgentSpend(uint256 amount) internal {
        if (rev.windowStart() != ghostWindowStart) {
            // The contract opened a new window during this refund.
            ghostWindowStart = rev.windowStart();
            ghostWindowSpent = amount;
        } else {
            ghostWindowSpent += amount;
        }
        ghostAgentTotal += amount;
    }

    // ------------------------------------------------------------ settle

    function settle(uint256 keySeed, uint256 callerSeed) external {
        if (keys.length == 0) return;
        bytes32 key = keys[keySeed % keys.length];
        Reversa.Order memory o = rev.orderOf(key);

        token.clearLog();
        vm.prank(callerSeed % 2 == 0 ? stranger : relayer);
        try rev.settle(key) {
            calls["settle"]++;
            uint256 toMerchant;
            uint256 fee;
            for (uint256 i = 0; i < token.logLength(); i++) {
                (address to, uint256 value) = token.logAt(i);
                if (to == rev.payout() && toMerchant == 0) toMerchant = value;
                else if (to == rev.feeRecipient()) fee = value;
                else badSettleTransfers++;
            }
            uint256 net = o.amount - o.refunded;
            if (toMerchant + fee != net) badSettleTransfers++;
            if (fee * 10_000 > net * 500) badFee++;

            ghostToMerchant += toMerchant;
            ghostFees += fee;
            ghostSettledNet += net;
            settledSeen[key] = true;
            refundedAtSettle[key] = o.refunded;
        } catch {}
    }

    // ------------------------------------------------------------ time and owner actions

    function warp(uint256 secs) external {
        vm.warp(block.timestamp + bound(secs, 1, 120));
    }

    function warpLong(uint256 secs) external {
        vm.warp(block.timestamp + bound(secs, 1 hours, 26 hours));
    }

    function setAgent(uint256 perRefund, uint256 daily, uint256 total, uint256 life) external {
        perRefund = bound(perRefund, 1, 40e6);
        daily = bound(daily, 1, 80e6);
        total = bound(total, 1, 300e6);
        life = bound(life, 1 hours, 10 days);
        vm.prank(owner);
        rev.setAgent(agent, uint64(block.timestamp + life), perRefund, daily, total);
        ghostWindowStart = rev.windowStart();
        ghostWindowSpent = 0;
        ghostAgentTotal = 0;
        calls["setAgent"]++;
    }

    function revokeAgent(uint256 seed) external {
        if (seed % 3 != 0) return; // revoke in a third of the calls, so the agent is usually on
        vm.prank(owner);
        rev.revokeAgent();
    }

    function togglePause(uint256 seed) external {
        bool isPaused = rev.paused(); // read first: a view call would use up the prank
        if (!isPaused && seed % 4 != 0) return; // pause less often than unpause
        vm.prank(owner);
        if (isPaused) rev.unpause();
        else rev.pause();
    }

    function setFee(uint16 bps) external {
        vm.prank(owner);
        rev.setFee(uint16(bound(bps, 0, 500)), feeRecipient);
    }

    function setHold(uint32 s) external {
        vm.prank(owner);
        rev.setHoldSeconds(uint32(bound(s, 60, 2 days)));
    }
}

/// @notice SPEC §5 invariants. Each one runs its own 256-run campaign of random handler calls.
/// forge-config: default.invariant.runs = 256
/// forge-config: default.invariant.depth = 100
/// forge-config: default.invariant.fail-on-revert = false
contract ReversaInvariantTest is Test {
    RecordingUSD8 token;
    Reversa rev;
    ReversaHandler h;

    function setUp() public {
        vm.warp(1_700_000_000);
        token = new RecordingUSD8();
        rev = new Reversa(
            IERC20(address(token)), makeAddr("inv-owner"), makeAddr("inv-payout"), 300, 250, makeAddr("inv-fee")
        );
        token.watch(address(rev));
        h = new ReversaHandler(token, rev);

        bytes4[] memory selectors = new bytes4[](12);
        selectors[0] = h.pay.selector;
        selectors[1] = h.payGasless.selector;
        selectors[2] = h.refund.selector;
        selectors[3] = h.settle.selector;
        selectors[4] = h.warp.selector;
        selectors[5] = h.warpLong.selector;
        selectors[6] = h.setAgent.selector;
        selectors[7] = h.revokeAgent.selector;
        selectors[8] = h.togglePause.selector;
        selectors[9] = h.setFee.selector;
        selectors[10] = h.setHold.selector;
        selectors[11] = h.agentRefund.selector;
        targetSelector(FuzzSelector({addr: address(h), selectors: selectors}));
        targetContract(address(h));
    }

    // 1. Every refund transfer goes to order.payer. Checked two ways: per call (the token's
    //    transfer log) and globally (each payer's balance is exactly start - paid + refunded).
    function invariant_1_refundRecipientIsAlwaysThePayer() public view {
        assertEq(h.badRefundRecipient(), 0, "refund sent to a non-payer");
        assertEq(h.badUnauthorizedRefund(), 0, "unauthorized refund succeeded");
        for (uint256 i = 0; i < 3; i++) {
            address p = h.payers(i);
            assertEq(
                token.balanceOf(p), h.START_BALANCE() - h.ghostPaidBy(p) + h.ghostRefundedTo(p), "payer balance"
            );
        }
        // The callers themselves never receive anything.
        assertEq(token.balanceOf(h.agent()), 0, "agent got tokens");
        assertEq(token.balanceOf(h.owner()), 0, "owner got tokens");
        assertEq(token.balanceOf(h.stranger()), 0, "stranger got tokens");
        assertEq(token.balanceOf(h.relayer()), 0, "relayer got tokens");
    }

    // 2. For every order, refunded <= amount.
    function invariant_2_refundedNeverExceedsAmount() public view {
        uint256 n = h.keysLength();
        for (uint256 i = 0; i < n; i++) {
            Reversa.Order memory o = rev.orderOf(h.keys(i));
            assertLe(o.refunded, o.amount);
        }
    }

    // 3. A settled order can never be refunded.
    function invariant_3_settledOrdersNeverRefunded() public view {
        assertEq(h.badRefundOnSettled(), 0);
        uint256 n = h.keysLength();
        for (uint256 i = 0; i < n; i++) {
            bytes32 k = h.keys(i);
            if (h.settledSeen(k)) {
                Reversa.Order memory o = rev.orderOf(k);
                assertTrue(o.settled);
                assertEq(o.refunded, h.refundedAtSettle(k));
            }
        }
    }

    // 4. Within each budget window, agent spend never exceeds dailyBudget.
    //    Plus the lifetime cap (§11): agent spend never exceeds totalBudget.
    function invariant_4_agentSpendWithinBudgets() public view {
        assertLe(h.ghostWindowSpent(), rev.dailyBudget(), "window spend > dailyBudget");
        assertLe(rev.windowSpent(), rev.dailyBudget(), "contract windowSpent > dailyBudget");
        assertLe(h.ghostAgentTotal(), rev.totalBudget(), "lifetime spend > totalBudget");
        assertEq(rev.totalSpent(), h.ghostAgentTotal(), "totalSpent mismatch");
    }

    // 5. Paid out (refunds + settlements + fees) never exceeds paid in, and the contract
    //    holds at least the sum of unsettled, unrefunded amounts.
    function invariant_5_paidOutNeverExceedsPaidIn() public view {
        uint256 out = h.ghostRefunded() + h.ghostToMerchant() + h.ghostFees();
        assertLe(out, h.ghostIn(), "out > in");
        assertEq(token.balanceOf(address(rev)), h.ghostIn() - out, "balance != in - out");

        uint256 owed;
        uint256 n = h.keysLength();
        for (uint256 i = 0; i < n; i++) {
            Reversa.Order memory o = rev.orderOf(h.keys(i));
            if (!o.settled) owed += o.amount - o.refunded;
        }
        assertGe(token.balanceOf(address(rev)), owed, "balance < owed");
        assertEq(token.balanceOf(rev.payout()), h.ghostToMerchant(), "payout balance");
        assertEq(token.balanceOf(rev.feeRecipient()), h.ghostFees(), "fee balance");
    }

    // 6. An EIP-3009 authorization pays exactly one (payer, orderId) and cannot be replayed.
    function invariant_6_authorizationBoundAndNotReplayable() public view {
        assertEq(h.badAuthReuse(), 0);
    }

    // 7. Fees never exceed 5% of the settled amount.
    function invariant_7_feeAtMost5Percent() public view {
        assertEq(h.badFee(), 0, "single settle fee > 5%");
        assertEq(h.badSettleTransfers(), 0, "settle paid an unexpected address");
        assertLe(h.ghostFees() * 10_000, h.ghostSettledNet() * 500, "total fees > 5%");
    }
}
