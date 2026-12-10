# Progress

## Done

### Stage 1
- `contracts/src/Reversa.sol`: pay, payWithAuthorization, refund (checks in spec order, shared with `previewRefund`), settle, owner functions, views, events.
- SPEC.md §10: v1.1 decisions.

### Stage 2
- **Contract changes (SPEC.md §11):**
  - Agent lifetime cap: `setAgent(..., totalBudget)`, `totalSpent`, code 12 `TotalBudgetExceeded`; `agentBudgetRemaining()` returns the smaller of the daily and lifetime remainders.
  - Gasless nonce is now `keccak256(this, payer, orderId)`, exposed as `authNonce()`.
  - Invariant 4 reworded to "within each budget window"; the window-boundary limitation is documented.
  - The four previously silent choices are recorded.
- **Unit tests** (`test/Reversa.t.sol`): 63 tests, including 3 fuzz tests at 256 runs each. New: code 12, lifetime not refilled by a new window, limit order (per-refund, then daily, then lifetime), `authNonce` binding, and the same orderId on a second deployment.
- **Invariant tests** (`test/ReversaInvariant.t.sol`): all 7 SPEC §5 invariants, 256 runs × 100 calls = 25,600 random calls per campaign. A handler drives pay, gasless pay, owner/agent/stranger/payer refunds, settle, time jumps, setAgent, revoke, pause, fee and hold changes.
  - "Refund goes to the payer" is checked on actual token movements: a test token logs every transfer leaving the contract. Each payer's balance is also checked to equal start − paid + refunded.
  - "Paid out ≤ paid in" also checks that the contract balance equals in − out, and covers what is still owed.
  - **The tests catch bugs:** I planted two in a temporary copy of the contract. Refunds paid to the caller broke invariant 1. Settle ignoring refunds broke invariants 5 and 7. The contract was then restored.
- **Fork test** (`test/fork/ReversaFork.t.sol`, real tUSD8): gasless pay, agent refund, owner refund, agent cap check, settle refused before the window and paid after it. Also approve + pay, and signature replay/reuse.
- **Deploy:** `script/DeployReversa.s.sol` (constructor args from env vars, real tUSD8 only, chains 44005/440050 only, refuses anvil accounts on 44005). Make targets `deploy-reversa-fork` and `deploy-reversa-aevum` (both `--legacy`).
  - `make deploy-reversa-fork` was tried on a local fork: deployed, config read back correctly, transaction type 0, `FEE_BPS=501` refused.
  - `deploy-reversa-aevum` was **not** run: it needs your keystore and the real testnet.
- `make check` green: build, Shanghai check, 75 local tests, 6 fork tests, typecheck.

### Audit response (v1.3)
- **Contract:** the constructor, `setPayout` and `setFee` reject the contract's own address (`SelfRecipient`, audit L-4). No "agent cannot be a payer" rule: it would not stop the attack (SPEC §12.2).
- **Invariant campaign reaches the limits (T-1):**
  - Agent budgets are small compared with order sizes; `setAgent` is rarer; agent lifetimes are short; a new `agentDrain` action refunds until refused.
  - Coverage totals are summed over the whole campaign and asserted against minimums from run 128 on.
  - New invariant 8: `previewRefund` predicted every refund attempt.
  - A planted impossible minimum was checked to fail the run.
  - 12 campaigns with random seeds all passed (no flakiness).

  Measured (one `make check` campaign, 258 runs × 100 calls):

  | Counter | Count | Worst of 8 seeds | Minimum asserted per 64 runs |
  |---|---:|---:|---:|
  | successful agent refunds | 2,271 | 2,155 | 150 |
  | per-refund cap hit (code 10) | 58 | 40 | 3 |
  | daily budget exhausted (code 11) | 478 | 153 | 12 |
  | lifetime budget exhausted (code 12) | 58 | 27 | 2 |
  | 24h window resets | 111 | 42 | 3 |
  | expired-agent attempts (code 3) | 1,198 | 844 | 60 |
  | settled-order attempts (code 6) | 280 | 181 | 15 |

  Before the rework, the auditor measured only 1 of 257 runs ending with a budget used up.
- **`previewRefund` fuzz (T-2):** 1,024 runs, now with expired agent, settled order, 24h window reset, revoke and pause. Every code 0–12 is reached on each of 3 seeds measured. For example, seed 1: OK 262, NotAuthorized 165, AgentNotSet 22, AgentExpired 103, Paused 16, OrderNotFound 41, AlreadySettled 53, HoldWindowClosed 230, ZeroAmount 7, RefundExceedsPaid 47, PerRefundCap 18, DailyBudget 6, TotalBudget 4. 22 agent attempts came after a window reset.
- **Audit docs:**
  - `docs/AUDIT.md`: a status table for all 23 findings (Fixed / Accepted / Documented), above the auditor's unchanged text.
  - `contracts/test/audit/ReversaAudit.t.sol`: 3 `test_regression_L4_*` tests and 12 `test_limitation_*` tests.
  - SPEC.md §12: audit outcome and threat model.
- `.claude/` added to `.gitignore`.
- `make check` green: 93 local tests (66 unit, 15 audit, 11 Checkout, 1 invariant suite with 8 invariants) and 6 fork tests.

### Stage 3A: storefront, gasless checkout, relayer, receipt (web app)
- **Deployed** on Aevum testnet (44005): Reversa `0x33648b39DB3Ed349d05337aeFFD40866DDD0f80D`, block 5343581, agent set with a 10-day expiry. Recorded in `docs/DEPLOYMENTS.md` (addresses, tx hashes, settings read back from the chain, deployed commit `86c3c6c` checked against the deploy tx bytecode).
- **Rebrand:** Reversa name, wordmark, favicon, metadata, one light design system (`docs/DESIGN.md`, contrast measured, all text at least 4.5:1). Aevum is the only network in the UI (no switcher). The kit's Setup and Docs pages moved to `/dev` and `/dev/docs`.
- **Shop and checkout:** `/` and `/checkout/[sku]`, three items at 0.05, 0.10 and 0.25 tUSD8 from the server-side price list `web/src/lib/catalog.ts`. Gasless pay signs EIP-3009 `ReceiveWithAuthorization` with the nonce read from `Reversa.authNonce(payer, orderId)` (cross-checked against a local computation), 9 minute signature. Approve + pay stays as a fallback.
- **Relayer** `/api/relay` (rules in `web/src/lib/relay-guard.ts`, notes in `docs/RELAYER.md`): only `payWithAuthorization`, exact server price, window at most 10 minutes, simulate before sending, legacy tx, per-IP and per-payer rate limit, daily cap, refuses anvil keys on a real network, idempotent per order key (payer + orderId).
- **Receipt** `/receipt/[orderKey]`: polls the chain every 3 seconds over HTTPS, timeline Paid, hold countdown, Settled or Refunded, tx hashes, explorer links, plain-language status, shareable URL.
- **Errors:** every Reversa custom error and `previewRefund` code is mapped in `web/src/lib/errors.ts` (a test reads `Reversa.sol` and fails on any gap).
- **Tests:** 56 web tests (`make test-web`, part of `make check`) on top of the 93 local and 6 fork contract tests. Two planted bugs were caught.
- **Checked on a local fork of Aevum** with the real deployed contract (anvil keys, local only): gasless purchase through `/api/relay`; two identical concurrent requests plus a retry sent exactly one transaction (relayer nonce +1); receipt page in all of Held, Refunded in full, and Partly refunded then Settled with fee; no browser console errors on any page.
- **Limits of this check:** the wallet pop-up path (MetaMask signing the typed data from the page) has not been run by me. The first real wallet run on Aevum is the item below.

### Stage 3A known limitations
- **Relayer limits are in memory only** (rate limits, daily cap, idempotency memory). On serverless hosts each instance has its own copy and a cold start wipes it. The chain still blocks double payment and every send is simulated first. Move to a shared store before real use (`docs/RELAYER.md`).
- **Nothing calls `settle` yet.** After the hold window a Held order shows "Ready to release". Someone has to call `Reversa.settle(orderKey)` (anyone may). The web app has no button for it.
- The receipt's first load scans for the `Paid` event from the deploy block (or from `?b=<block>` in the link the checkout gives you). Fine now, a few requests; a busy contract would want an indexer.
- `next build` printed a security advisory for the pinned Next.js 16.4.3. Not upgraded (not asked for); decide before any public deploy.

## Gas (real tUSD8 on an Aevum fork, `--isolate`, successful calls)

Execution gas from the call trace. A real transaction adds a base cost of about 21,000 plus calldata.

| Call | Gas | Notes |
|---|---:|---|
| `pay` | 153,138 | approve + pay; new order |
| `payWithAuthorization` | ~188,060 | gasless, submitted by a relayer; new order |
| `refund` (agent, first refund on the order) | 145,061 | first write to `refunded`, `windowSpent` and `totalSpent` |
| `refund` (owner, later refund) | 69,129 | updates existing values |
| `settle` (with fee) | 117,067 | two transfers: payout + fee recipient |

Reproduce: `cd contracts && forge test --match-path test/fork/ReversaFork.t.sol --fork-url https://rpc-test.qday.info --isolate -vvvv`

## Known limitations (to carry into the README; full list in SPEC.md §12)
- **Budget window boundary:** up to 2 × `dailyBudget` can go out in a short time across a window boundary. The per-refund cap and the lifetime `totalBudget` bound it.
- The contract does not know prices. The app must compare the paid amount with the expected price before delivering.
- Fee and payout are read at settle time, so changes apply to orders still on hold (fee capped at 5%).
- A stolen agent key can cost up to `totalBudget`, including through the agent-as-customer attack. `setAgent` refills the budget, so never automate it.
- tUSD8 is upgradeable and can blacklist addresses. `owner` is immutable. Tokens sent straight to the contract are stuck.

## Next
- **Stage 3A hand-off:** run a real gasless purchase on Aevum with the customer wallet (steps in the hand-off message), then record the first purchase tx in `docs/DEPLOYMENTS.md`.
- **Stage 3B (not started):** `/merchant` dashboard (owner wallet, KPIs, orders table from events via `getLogsChunked`, agent panel with budget/limits/expiry and Revoke, CSV export); `/api/agent` refund route (deterministic policy engine by default, Claude tool calling only if `ANTHROPIC_API_KEY` is set, agent key server-side only); `/attack-lab` (compromised-agent simulator through `previewRefund` and `eth_call`).
- Plain-English contract and risk summary for a non-programmer.
- README: PQA Labs credit, Reversa section, roadmap (SPEC §8), known limitations, gas table, deploy instructions, link `docs/DEPLOYMENTS.md`.
- Shared store for the relayer limits; a way to call `settle`.
