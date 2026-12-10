// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Reversa} from "../src/Reversa.sol";
import {MockUSD8} from "../src/mocks/MockUSD8.sol";
import {Signing} from "./Signing.sol";
import {console} from "forge-std/console.sol";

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

    uint256 public badPreviewMismatch; // previewRefund said OK but refund failed, or the reverse

    // Call counters, to show the campaign actually exercised each path.
    mapping(bytes32 => uint256) public calls;

    // Coverage ghosts (audit T-1): prove the limits were actually reached, not just configured.
    uint256 public agentRefundsOk; // successful agent refunds
    uint256 public perRefundCapHits; // agent refused with code 10
    uint256 public dailyBudgetExhausted; // agent refused with code 11
    uint256 public totalBudgetExhausted; // agent refused with code 12
    uint256 public windowResets; // an agent refund opened a new 24h window
    uint256 public expiredAgentAttempts; // agent refused with code 3
    uint256 public settledOrderAttempts; // any refund attempt on a settled order (code 6)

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
        // Small budgets relative to orders (1..100 tUSD8), so the limits are hit regularly.
        rev.setAgent(agent, uint64(block.timestamp + 2 days), 2e6, 5e6, 12e6);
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
        // Up to twice the per-refund cap: about half the attempts are over it (code 10).
        amount = bound(amount, 1, _min(o.amount - o.refunded + 1, 2 * rev.perRefundMax() + 1));
        _tryRefund(agent, key, o, amount, reason);
    }

    /// A hijacked agent's best move: refund the cap again and again until the contract refuses.
    /// This drives the daily and lifetime budgets to exhaustion.
    function agentDrain(uint8 reason) external {
        if (keys.length == 0) return;
        for (uint256 i = 0; i < 8; i++) {
            bytes32 key = keys[keys.length - 1 - (i % _min(keys.length, 3))];
            Reversa.Order memory o = rev.orderOf(key);
            uint256 left = o.amount - o.refunded;
            if (left == 0) continue;
            uint256 amount = _min(left, rev.perRefundMax());
            if (amount == 0) return;
            if (!_tryRefund(agent, key, o, amount, reason)) return; // refused: stop, like a real attacker
        }
    }

    function _tryRefund(address caller, bytes32 key, Reversa.Order memory o, uint256 amount, uint8 reason)
        internal
        returns (bool ok)
    {
        uint8 code = rev.previewRefund(caller, key, amount);
        if (code == rev.CODE_ALREADY_SETTLED()) settledOrderAttempts++;
        if (caller == agent && caller != owner) {
            if (code == rev.CODE_AGENT_EXPIRED()) expiredAgentAttempts++;
            else if (code == rev.CODE_PER_REFUND_CAP_EXCEEDED()) perRefundCapHits++;
            else if (code == rev.CODE_DAILY_BUDGET_EXCEEDED()) dailyBudgetExhausted++;
            else if (code == rev.CODE_TOTAL_BUDGET_EXCEEDED()) totalBudgetExhausted++;
        }

        token.clearLog();
        vm.prank(caller);
        try rev.refund(key, amount, reason) {
            ok = true;
            if (code != 0) badPreviewMismatch++;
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
            if (caller == agent && caller != owner) {
                agentRefundsOk++;
                _trackAgentSpend(amount);
            }
        } catch {
            if (code == 0) badPreviewMismatch++;
        }
    }

    function _min(uint256 a, uint256 b) internal pure returns (uint256) {
        return a < b ? a : b;
    }

    function _trackAgentSpend(uint256 amount) internal {
        if (rev.windowStart() != ghostWindowStart) {
            // The contract opened a new window during this refund.
            windowResets++;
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
        // Rare (a quarter of the calls): each setAgent refills both budgets, which would
        // otherwise stop them from ever running out.
        if (life % 4 != 0) return;
        // Small relative to orders of 1..100 tUSD8, so caps and budgets are reached.
        perRefund = bound(perRefund, 0.5e6, 5e6);
        daily = bound(daily, 2e6, 15e6);
        total = bound(total, 3e6, 20e6);
        life = bound(life, 1 hours, 2 days); // short, so the agent also expires regularly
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

        bytes4[] memory selectors = new bytes4[](13);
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
        selectors[12] = h.agentDrain.selector;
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

    // Extra: previewRefund predicted the outcome of every refund attempt in the campaign.
    function invariant_8_previewAlwaysPredictsRefund() public view {
        assertEq(h.badPreviewMismatch(), 0);
    }

    // ------------------------------------------------------------ campaign coverage (audit T-1)
    //
    // Contract state is reset between runs, so totals are carried across runs in process env vars
    // (vm.setEnv). From run 128 on, after every run, the totals are checked against minimums that
    // grow with the number of runs. If the handler ever stops reaching a limit, this fails.
    // The minimums are about a third of what was measured (see PROGRESS.md), so random seeds
    // don't cause flaky failures.

    uint256 constant CHECK_EVERY = 64;

    function _add(string memory k, uint256 v) internal returns (uint256 t) {
        k = string.concat("REVERSA_INV_", k);
        t = vm.envOr(k, uint256(0)) + v;
        vm.setEnv(k, vm.toString(t));
    }

    function afterInvariant() public {
        uint256 runs = _add("RUNS", 1);
        uint256 agentOk = _add("AGENT_OK", h.agentRefundsOk());
        uint256 capHits = _add("CAP", h.perRefundCapHits());
        uint256 daily = _add("DAILY", h.dailyBudgetExhausted());
        uint256 total = _add("TOTAL", h.totalBudgetExhausted());
        uint256 resets = _add("RESETS", h.windowResets());
        uint256 expired = _add("EXPIRED", h.expiredAgentAttempts());
        uint256 settled = _add("SETTLED", h.settledOrderAttempts());
        // Logged every run; Foundry shows the last run's output, i.e. the campaign totals.
        console.log(
            string.concat(
                "coverage after ", vm.toString(runs), " runs: agentRefundsOk=", vm.toString(agentOk),
                " perRefundCapHits=", vm.toString(capHits), " dailyBudgetExhausted=", vm.toString(daily)
            )
        );
        console.log(
            string.concat(
                "  totalBudgetExhausted=", vm.toString(total), " windowResets=", vm.toString(resets),
                " expiredAgentAttempts=", vm.toString(expired), " settledOrderAttempts=", vm.toString(settled)
            )
        );
        if (runs >= 2 * CHECK_EVERY) _checkCoverage(runs, agentOk, capHits, daily, total, resets, expired, settled);
    }

    function _checkCoverage(
        uint256 runs,
        uint256 agentOk,
        uint256 capHits,
        uint256 daily,
        uint256 total,
        uint256 resets,
        uint256 expired,
        uint256 settled
    ) internal pure {
        // Minimums per 64 runs, set from the measured campaign.
        uint256 k = runs / CHECK_EVERY;
        assertGe(agentOk, k * MIN_AGENT_OK, "coverage: too few successful agent refunds");
        assertGe(capHits, k * MIN_CAP, "coverage: per-refund cap rarely hit");
        assertGe(daily, k * MIN_DAILY, "coverage: daily budget rarely exhausted");
        assertGe(total, k * MIN_TOTAL, "coverage: lifetime budget rarely exhausted");
        assertGe(resets, k * MIN_RESETS, "coverage: 24h window rarely reset");
        assertGe(expired, k * MIN_EXPIRED, "coverage: expired agent rarely tried");
        assertGe(settled, k * MIN_SETTLED, "coverage: settled orders rarely tried");
    }

    // Measured worst case over 8 seeds, per 257 runs: agentRefundsOk 2155, perRefundCapHits 40,
    // dailyBudgetExhausted 153, totalBudgetExhausted 27, windowResets 42, expiredAgentAttempts 844,
    // settledOrderAttempts 181. Minimums below are per 64 runs, roughly a third of that.
    uint256 constant MIN_AGENT_OK = 150;
    uint256 constant MIN_CAP = 3;
    uint256 constant MIN_DAILY = 12;
    uint256 constant MIN_TOTAL = 2;
    uint256 constant MIN_RESETS = 3;
    uint256 constant MIN_EXPIRED = 60;
    uint256 constant MIN_SETTLED = 15;
}
