# Audit status

The audit text below is kept exactly as the auditor wrote it (it refers to commit `02fc123`, with
`AUDIT.md` at the repo root). This table records what was done about each finding.
Threat model and accepted risks: [SPEC.md §12](../SPEC.md#12-audit-outcome-and-threat-model).

- **Fixed**: the contract or tests were changed. Regression tests: `test_regression_*` in
  `contracts/test/audit/ReversaAudit.t.sol`.
- **Accepted**: the behaviour stays, for the reason given. **Documented**: it stays and is written
  up in SPEC.md §12 (or §11). Both keep their proof-of-concept as `test_limitation_*`, which passes
  because the behaviour still happens.

| ID | Severity | Status | What was done / why |
|---|---|---|---|
| M-1 | Medium (design) | Documented | No contract change. An "agent cannot be a payer" rule would not help: the thief pays from a second wallet and uses the agent key only to refund. The worst case is bounded by `totalBudget`; set it to what the merchant can afford to lose (SPEC §12.1–12.2). PoC: `test_limitation_M1_*`. |
| L-1 | Low | Documented | `setAgent` refills the lifetime budget by design (SPEC §11.2). Never automate renewal (SPEC §12.4). PoC: `test_limitation_L1_*`. |
| L-2 | Low | Accepted | Budget burn costs the attacker gas and moves no money to them. Banning the agent as payer would not stop it (any second wallet works). Escape hatch: owner revokes the agent and refunds customers directly (owner refunds ignore agent budgets) (SPEC §12.3). PoC: `test_limitation_L2_*`. |
| L-3 | Low | Documented | tUSD8 is a token we don't control: it can blacklist addresses and pause. The owner can recover a blacklisted payout or fee recipient with `setPayout` / `setFee` (SPEC §12.5). PoCs: `test_limitation_L3*`. |
| L-4 | Low | **Fixed** | Constructor, `setPayout` and `setFee` reject `address(this)` with `SelfRecipient`. Tests: `test_regression_L4_*`, plus unit tests in `Reversa.t.sol`. |
| I-1 | Info | Accepted | `agentBudgetRemaining()` is a pure budget figure (SPEC §10.4). Apps must use `previewRefund`, which checks revoke, expiry, pause and every cap. PoC: `test_limitation_I1_*`. |
| I-2 | Info | Accepted | The owner is already unrestricted. Running the AI agent with the owner key is an operational mistake the contract cannot prevent. Use a separate agent key. PoC: `test_limitation_I2_*`. |
| I-3 | Info | Accepted | Harmless: a dead-on-arrival agent can do nothing. PoC: `test_limitation_I3_*`. |
| I-4 | Info | Documented | Window boundary: up to 2 × `dailyBudget` in a short time (SPEC §11.1). PoC: `test_limitation_I4_*`. |
| I-5 | Info | Accepted | For the same block and state, preview and refund share one function. Token-level reverts (L-3) and timing between preview and mining are inherent. The app must simulate right before sending. PoC: `test_limitation_I5_*`. |
| I-6 | Info | Documented | No sweep function (it would be a new feature). Tokens sent directly to the contract are stuck (SPEC §12.7). PoC: `test_limitation_I6_*`. |
| I-7 | Info | Documented | tUSD8 is upgradeable and has admins: a trust assumption (SPEC §12.5). |
| I-8 | Info | Documented | The owner key is the crown jewel and immutable. Roadmap: multisig and ownership transfer (SPEC §12.6). |
| I-9 | Info | Accepted | Inherent: a hijacked agent can front-run revoke or pause, but only within its remaining budget. Keep budgets small (SPEC §12.1). |
| I-10 | Info | Accepted | `reason` is informational only (SPEC §3). Readers must handle unknown values. |
| I-11 | Info | Documented | `OWNER` is permanent (SPEC §12.6). The deploy script prints every value; check them before broadcasting. |
| I-12 | Info | Accepted | Harmless for funds. The relayer must simulate before sending (CLAUDE.md relayer rules). |
| T-1 | Test | **Fixed** | Invariant handler reworked: small agent budgets, rarer `setAgent`, an `agentDrain` action. Coverage ghosts (successful agent refunds, cap hits, daily and lifetime exhaustion, window resets, expired-agent attempts, settled-order attempts) are totalled across the campaign and asserted against minimums. A new invariant 8 checks that `previewRefund` predicted every refund attempt. The auditor's `InvariantCoverage.t.sol` was folded into `ReversaInvariant.t.sol` and removed. |
| T-2 | Test | **Fixed** | `testFuzz_previewMatchesRefund` (1,024 runs) now covers expired agent, settled order, the 24h window reset, revoke and pause. All codes 0–12 are reached. |
| T-3 | Test | Documented | Blacklist behaviour is tested with a blacklisting mock (`test_limitation_L3*`). No fork test with the real blacklister (accepted for v1). |
| T-4 | Test | Accepted | Agent replacement is covered by the unit test `test_agent_replacedAgentLosesAccess`. The agent-as-payer and agent-as-owner cases are covered by `test_limitation_M1_*`, `test_limitation_L2_*` and `test_limitation_I2_*`. |
| T-5 | Test | Accepted | Signature tampering with a different payer, amount or deployment is covered by unit and fork tests (`test_payWithAuthorization_*`). |
| T-6 | Test | Documented | Invariants define "safe" the same way the contract does. The gaps (M-1, L-1) are covered by the threat model in SPEC §12. |

---

# Reversa: adversarial audit

Scope: `contracts/src/Reversa.sol` (as of commit `02fc123`), `contracts/test/Reversa.t.sol`,
`contracts/test/ReversaInvariant.t.sol` (+ handler), `contracts/test/fork/ReversaFork.t.sol`,
`contracts/script/DeployReversa.s.sol`, checked against `SPEC.md` v1.2.

Proof-of-concept tests: `contracts/test/audit/ReversaAudit.t.sol` (13 tests) and
`contracts/test/audit/InvariantCoverage.t.sol` (measures the invariant campaign). Every PoC
**passes**, which means the behaviour it describes really happens. Run them with:

```
cd contracts && forge test --match-path 'test/audit/*' -vv
```

`make check` still passes with these files in place (89 local tests, 6 fork tests, typecheck).
`contracts/src` was not edited.

## Summary

**No Critical or High findings.** I could not break the central claim as written:

- every refund transfer goes to `order.payer` (there is no recipient parameter, and `payer` is
  written only once, when the order is created);
- the total refunded for an order can never exceed `order.amount`;
- an agent can never exceed `perRefundMax`, `dailyBudget` per window, or `totalBudget` per
  agent configuration;
- the refund window (`now < releaseAt`) and the settle window (`now >= releaseAt`) never overlap,
  so an order can never be both refunded and settled;
- each settle pays out exactly `amount - refunded`, so the contract can never pay out more than
  it took in.

The real risks are at the edges of that claim. **"Back to the payer" is not the same as "no
loss"** when the attacker is also a customer (M-1). Several limits are reset by `setAgent`
(L-1). The real tUSD8 can blacklist addresses (L-3).

| ID | Severity | Title |
|---|---|---|
| M-1 | Medium (design) | A hijacked agent plus the attacker's own purchases means free goods, up to the budget |
| L-1 | Low | Calling `setAgent` again (e.g. only to extend expiry) refills the "lifetime" budget |
| L-2 | Low | A hijacked agent can use up the whole budget on self-made orders (refund DoS) |
| L-3 | Low | tUSD8 blacklisting: a blocked payer cannot be refunded; a blocked payout or fee recipient blocks every settle |
| L-4 | Low | `payout` or `feeRecipient` can be set to the Reversa contract itself, which locks the money for good |
| I-1 … I-12 | Informational | see below |
| T-1 … T-6 | Test weaknesses | see below |

---

## Medium

### M-1: A hijacked agent plus the attacker's own purchases means free goods (design, not a code bug)

**What is wrong.** The contract promises that a stolen agent key can only send money back to
the person who paid. Nothing stops the thief from *also being a paying customer*. They buy goods,
the merchant ships (the app sees a valid payment), and they use the agent key to refund their
own orders while the hold window is open. The money goes "back to the payer", exactly as
promised, but the payer is the attacker and the merchant has lost the goods.

**Attack.** The attacker steals the agent key (from the AI agent's server). From their own wallet
they pay 3 orders of 20 tUSD8 and the goods ship. They call `refund(...)` with the agent key on
each order inside the hold window. They get back up to `dailyBudget` per window and
`totalBudget` in total.

**PoC.** `test_L2_hijackedAgentRefundsAttackersOwnPurchases`: the attacker pays 60, gets 50 back
(the daily budget), and keeps the goods.

**Why it matters.** This is the *realistic* way to profit from a hijacked agent, and it falls
outside the claim the README and the demo make. The loss is capped by the budgets, which is the
point of having them, but the claim needs that caveat.

**Suggested fix (needs your decision, since it would change SPEC.md):**
- Off-chain, no contract change: deliver goods, or at least high-value goods, only after the
  order is settled, or treat `totalBudget` as money you are willing to lose to a stolen agent
  key. Say so in the README next to the central claim.
- Optional contract changes (not in the spec, so not built): a per-order agent cap as a % of
  `order.amount`, or requiring the owner for refunds above a threshold.

---

## Low

### L-1: Calling `setAgent` again refills the "lifetime" budget

**What is wrong.** `setAgent` always resets `totalSpent = 0` and the daily window (SPEC §11.2
says so). The only way to change *anything* about the agent, even just to extend its expiry,
is `setAgent`. So every routine renewal silently gives the agent a fresh lifetime budget.
"Lifetime" really means "since the last `setAgent` call".

**Attack.** The owner configures `totalBudget = 20`. A hijacked agent spends 20. The owner (or an
ops script) extends the expiry with the same limits, and the agent can spend 20 more. If renewal
is automated (for example a daily cron), the lifetime cap means nothing.

**PoC.** `test_L1_setAgentRenewalResetsLifetimeBudget`: the agent spends 40 against a "20" cap
across one renewal.

**Suggested fix (spec decision):** do not reset `totalSpent` when the agent address is unchanged,
or add a separate `setAgentExpiry` that leaves the counters alone. At minimum, document that
renewing the agent resets its budgets, and never automate `setAgent`.

### L-2: A hijacked agent can use up the budget on self-made orders (refund DoS)

**What is wrong.** The agent address can also be a payer. With a stolen key, an attacker pays
orders from the agent address and refunds them to the agent address. This costs only gas, and it
uses up `dailyBudget` and `totalBudget`, so real customers' refunds get refused (codes 11 and 12)
until the owner steps in.

**PoC.** `test_L2b_agentBurnsBudgetOnSelfOrders_DoSForRealCustomers`.

**Impact.** No money is lost, only refund availability. Someone with the agent key can already
refuse to do refunds, so this adds little beyond being harder to spot on-chain.

**Suggested fix:** make `pay` / `payWithAuthorization` revert when `payer == agent` (cheap). Also
alert when the agent's budget runs out. This is not in the spec, so it is your call.

### L-3: tUSD8 blacklisting can block refunds and settlement

I confirmed on Aevum testnet that the real tUSD8 is a USDC-style FiatToken behind an upgradeable
proxy, with a live `blacklister`, `pauser` and `owner`
(`isBlacklisted(address)`, `paused()`, `blacklister()` all respond).

**What is wrong / scenarios.**
1. **Payer blacklisted after paying:** every refund to them reverts inside the token, and
   `previewRefund` still returns `0` (OK) because it only checks Reversa's own rules. The order can
   still be settled, so the money goes to the merchant and nothing is stuck. The customer just
   can't be refunded on-chain.
   PoC: `test_L3_blacklistedPayer_previewSaysOkButRefundReverts`.
2. **`payout` blacklisted:** *every* `settle` reverts, and after the hold window refunds are closed
   too, so all matured funds sit in the contract until the owner calls `setPayout`.
   PoC: `test_L3b_blacklistedPayoutBlocksAllSettles_untilSetPayout` (it also shows that recovery
   works).
3. **`feeRecipient` blacklisted** (with fee > 0): every settle reverts until `setFee`.
   PoC: `test_L3c_blacklistedFeeRecipientBlocksSettle`.
4. **Reversa itself blacklisted, or the token paused:** everything freezes. Nothing in the
   contract can fix that.

**Why only Low:** cases 2 and 3 can be fixed by the owner, but only by the owner. `owner` is
`immutable` and cannot be transferred, so **a lost owner key plus a blacklisted payout means the
funds are locked for good.**

**Suggested fix:** document it. Keep the owner key safe, ideally a multisig or hardware wallet,
chosen at deploy time because it cannot be changed later. Optionally (spec change) pay out by
having the merchant pull funds instead of pushing them.

### L-4: `payout` / `feeRecipient` can be the contract itself, which locks the money for good

**What is wrong.** `setPayout` and `setFee` reject only `address(0)`. Setting either one to
`address(this)` (a copy-paste slip: the Reversa address is the one the merchant has to hand)
makes `settle` "pay" the contract itself. The order is marked settled, and there is no function
that can ever move those tokens out. The constructor and the deploy script have the same gap.

**PoC.** `test_L4_payoutSetToContractLocksFundsForever`: after settle, 49.5 tUSD8 stays in the
contract and the order shows `Settled`.

**Suggested fix:** `if (payout_ == address(this)) revert ...` in the constructor, `setPayout` and
`setFee`. Possibly also reject the token address. This is a one-line, low-risk change.

---

## Informational

- **I-1. `agentBudgetRemaining()` ignores revoke and expiry.** A revoked or expired agent still
  shows its full budget. It also ignores `perRefundMax`. An app that shows this number as "what
  the agent can refund now" will mislead. PoC: `test_I1_budgetRemainingIgnoresRevokeAndExpiry`.
  Fix: return 0 when `!agentActive || now >= agentExpiry`, or rename/document it.
- **I-2. `setAgent(owner, …)` is accepted, but the limits never apply.** The owner is checked
  first and is exempt, so the `AgentSet` event advertises limits that do not apply. If the AI
  agent runs with the owner key, it has no limits at all. PoC: `test_I2_agentEqualsOwner_limitsSilentlyIgnored`.
  Fix: `if (agent_ == owner) revert`.
- **I-3. `setAgent` accepts an expiry in the past and zero budgets.** The agent is dead on
  arrival. This is harmless but confusing. PoC: `test_I3_setAgentPastExpiryAccepted`.
- **I-4. The window edge (documented in SPEC §11.1) is confirmed:** 2 × `dailyBudget` within
  2 seconds. PoC: `test_I4_windowEdge_twoBudgetsInTwoSeconds`. Over any 24 hours the most an agent
  can spend is 2 × `dailyBudget`, and `totalBudget` (per L-1) bounds the rest.
- **I-5. `previewRefund` can disagree with `refund`** in two ways:
  (a) token-level reverts (L-3), where preview says 0 and refund reverts with a token error;
  (b) timing: preview runs at the latest block, and the transaction may land after `releaseAt`
  (code 7), after `agentExpiry` (code 3) or in a new window (a refusal that becomes OK). PoC:
  `test_I5_previewAtReleaseEdge`. For the same block and the same state they share one function
  (`_refundCode`), and I found no input where they disagree.
- **I-6. Tokens sent straight to the contract are stuck.** There is no sweep function. A sweep
  would be a new feature, so this should be documented, not built. PoC: `test_I6_strayTokensStuck`.
- **I-7. The token is upgradeable and has admins.** tUSD8 is a proxy
  (implementation `0xd6be708f41b07b2f4a7b48889b8e16626e317597`, admin
  `0x6032e6e660d5c05846b7f305f8a186fa59c6fb88` when I checked). If it were upgraded to charge a fee
  on transfer, `pay` would record more than it received and the last settle or refund would fail.
  This is out of our control. Document it as a trust assumption.
- **I-8. A compromised owner can take everything that matures.** `setPayout(attacker)` followed
  by `settle` on every matured order (and settle is permissionless). The owner can also raise the
  fee on held orders up to 5% (SPEC §11.4.4). This is the expected trust model, but the owner key
  is the real crown jewel and, being immutable, cannot later be moved to a multisig.
- **I-9. A hijacked agent can front-run revoke or pause.** It can watch for `revokeAgent` /
  `pause` and get its refunds mined first. The most it can do is `agentBudgetRemaining()` (and up
  to 2× at a window edge). Keep budgets small. This is inherent.
- **I-10. `reason` is not validated** (any 0–255). Event readers must handle unknown values.
- **I-11. Deploy script: `OWNER` is permanent.** A typo in `OWNER` cannot be undone, and the script
  does not check that `OWNER` is not a contract, the token, or something unexpected. Suggest
  printing the values and asking for confirmation, or failing if `OWNER` has code (unless it is
  meant to be a multisig). The anvil-key guard is correct for the documented use.
- **I-12. Gasless front-running is harmless but can waste relayer gas.** Anyone who sees a signed
  authorization can submit it first, and the result is the same order for the same payer. Changing
  the payer, amount, orderId, validity times or contract makes the token reject the signature
  (the nonce and `to` are bound). A payer can also call `pay` with the same `orderId` first, and the
  relayer's transaction then reverts with `AlreadyPaid`. Simulating before sending (already
  required in CLAUDE.md) covers this.

---

## Test weaknesses

- **T-1. Invariant call counters are collected but never checked.** The handler counts
  successful actions in `calls[...]` but no test asserts on them, so a broken handler could pass
  every invariant without testing anything. I measured one 256-run campaign
  (`InvariantCoverage.t.sol`):

  ```
  runs=257 pay=1973 gasless=2094 refundOwner=892 refundAgent=1072 settle=1446
  runsWithZeroAgentRefunds=31 runsEndingDailyExhausted=1 runsEndingTotalExhausted=1
  ```

  Every action does succeed overall, so nothing is fully untested. But **12% of runs have zero
  successful agent refunds**, and only **1 of 257 runs ends with the daily or lifetime budget used
  up**. The main cause is that `setAgent` is about 1 in 12 handler calls, and each call resets
  both budgets. **Invariant 4 (budgets) is therefore rarely tested at its limit.**
  Fix: add an `afterInvariant` that asserts the totals are above zero, make `setAgent` rarer, and
  add a handler action that keeps refunding with the agent until it is refused, counting refusals
  with codes 11 and 12.
- **T-2. `testFuzz_previewMatchesRefund` misses several paths.** Time is warped by at most
  `2 × HOLD` (600 s), so `AgentExpired` (expiry is 7 days away) and the 24h window reset are never
  reached. No order is ever settled, so `AlreadySettled` is never reached. The unit tests cover
  each code on its own, but the "preview always matches" property is only fuzzed on part of the
  state space.
- **T-3. There are no token-failure tests.** `MockUSD8` cannot blacklist or pause, so nothing
  tests a refund, payout or fee transfer that reverts. On the fork you *can* blacklist with the
  real token by impersonating `blacklister()` (`vm.prank(0x94ef…9C05)`); a fork test for L-3
  would be cheap.
- **T-4. The handler always uses the same agent address,** and never sets the agent to a payer or
  to the owner. Swapping to a new agent (and checking that the old one is locked out) is covered
  only by one unit test.
- **T-5. Invariant 6 only changes the `orderId`** (`+40`) and replays. It never tries a different
  payer, amount, deadline or deployment inside the campaign (some of these have unit tests).
- **T-6. M-1 and L-1 can't be caught by any invariant as written,** because the invariants define
  "safe" exactly the way the contract does. That is not a bug in the tests, but it is why they
  pass.

What is strong: invariant 1 checks every outgoing transfer through the token's transfer log
*and* each payer's exact balance. Invariant 5 asserts **equality** of the contract balance with
money in minus money out, not just `>=`. The fork test runs the full flow on the real token.

---

## What I checked and found sound

- Refund recipient: `o.payer` only. `payer` is written once in `_record`, which can't overwrite
  an existing order (the `AlreadyPaid` check).
- `refunded <= amount`: the check `amount > o.amount - o.refunded` can't underflow, because it
  already holds before the subtraction.
- Agent caps: the per-refund, daily and lifetime checks run in that order, and the counters grow
  only by amounts that passed the checks. Window reset: `>=` boundaries agree between preview
  and refund. No overflow is reachable.
- Expiry `now >= agentExpiry`; revoke takes effect in the same block; a replaced agent address
  loses access at once; pause blocks agent refunds but not owner refunds or settle (as specified).
- Hold boundary: refund requires `<`, settle requires `>=`, so they never overlap. `releaseAt` is
  fixed at payment, and `setHoldSeconds` doesn't touch existing orders.
- Fee math: `fee = net * bps / 10000` rounds down, and `toMerchant + fee == net` exactly. Fee is at
  most 5% and can't overflow at realistic amounts.
- Settle: one-shot (`settled` flag); fully refunded orders revert `NothingToSettle`; state is
  written before transfers; `nonReentrant` on every function that moves tokens.
- Keys: `abi.encode(address, bytes32)` is fixed-width, so no collisions; the orderKey and
  authNonce domains are separate (the nonce includes `address(this)`).
- Gasless: `receiveWithAuthorization` requires `to == msg.sender == Reversa`, so the signature
  can't be used directly on the token by others. Wrong payer, amount, order or contract is
  rejected; replay is rejected by both the token nonce and `AlreadyPaid`. The order is written
  before the external call, and if the call fails the whole transaction reverts.
- Access control: every setter is `onlyOwner`; the agent can't call any of them; `token` and
  `owner` are immutable; zero addresses are rejected where the spec requires it.
- The contract uses no Cancun opcodes (`make build` runs the Shanghai check and passes).

## What I could not check

- **The real tUSD8 implementation source.** Explorer verification doesn't work, so I relied on
  its behaviour (the fork tests) and the functions it answers to. I did not review its code.
- **Off-chain code.** No Reversa relayer or agent code exists yet (`web/src/app/api/relay` is the
  starter kit's). The relayer limits in CLAUDE.md (only our functions, price check, simulate,
  rate-limit, persistent daily cap) are unaudited because they are unwritten. M-1 and L-1 depend
  heavily on them.
- **Aevum-specific behaviour**: block-timestamp drift, how transactions are ordered and whether
  there is a public mempool (this matters for I-9 and I-12).
- **Formal proofs.** This is a manual review plus fuzzing, not formal verification.
