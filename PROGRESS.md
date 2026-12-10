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
- ~~Relayer limits are in memory only~~ Fixed: they are now in the shared store (Upstash Redis on Vercel), see "Shared server state" below.
- **Nothing calls `settle` yet.** After the hold window a Held order shows "Ready to release". Someone has to call `Reversa.settle(orderKey)` (anyone may). The web app has no button for it.
- The receipt's first load scans for the `Paid` event from the deploy block (or from `?b=<block>` in the link the checkout gives you). Fine now, a few requests; a busy contract would want an indexer.
- `next build` printed a security advisory for the pinned Next.js 16.4.3. Not upgraded (not asked for); decide before any public deploy.

### Stage 3B: release, merchant dashboard, refund assistant
- **Next.js upgraded** 16.4.3 to 16.5.1 (latest 16.x) with the normal package manager. `make check` and `next build` stayed green; no revert needed. The build no longer prints the security advisory.
- **`/api/settle`** (+ "Release funds" on the receipt when the status is Ready to release): the relayer sends only `Reversa.settle(orderKey)` for matured orders (checked against chain time), simulated first, legacy tx, idempotent per order, rate limited per IP and per order, in the shared daily cap with payments. Up to 10 orders per request. Shared relayer code moved to `lib/relayer-server.ts`.
- **`/merchant`**: read-only for everyone; write controls only for the contract's `owner()` (`0xc72C…1301`). KPIs (gross, refunded, net pending, settled, fees) and the orders table are rebuilt from Paid/Refunded/Settled events with `getLogsChunked` from the deploy block (later polls read only new blocks). "Release matured" bulk action, CSV export from the same events (formula-escaped).
- **Agent panel**: address, Active/Expired/Revoked, expiry, per-refund max, daily and lifetime budgets with what is left, `agentBudgetRemaining`, a gauge, the "worst case if the key is stolen" line, and a Revoke button (owner only, confirmation dialog, `revokeAgent()` from the owner wallet).
- **Refund requests**: "Request a refund" on the receipt (reason list, optional 300 character note, only while the hold window is open). **The paying wallet signs the request** (a free message signature) so nobody else can ask for it; this was added for safety and is not in the original brief.
- **`/api/agent`**: signed by the payer, then the written rules (`lib/refund-policy.ts` is the one file the merchant edits), then an optional Claude veto, then `previewRefund` must be 0, then `Reversa.refund(orderKey, amount, reason)` from the agent key (process.env only, never logged). Claude is used only if `ANTHROPIC_API_KEY` is set: two tools (`issue_refund`, `deny_refund`), neither takes an address or an amount, and it can turn a yes into a no but never a no into a yes. The note goes only to Claude (fenced as untrusted) and the audit log. One final decision per order. Every decision is logged and shown to the owner on the dashboard (signature-checked read).
- **Tests**: 129 web tests (73 new) plus 93 + 6 contract tests; `make check` green. Planted bugs (skip the preview gate, let the judge override the rules) were caught.
- **Docs**: `docs/DEPLOY.md` (Vercel, nothing deployed), `docs/DEPLOYMENTS.md` has the first order lifecycle evidence (paid, 0.04 refunded, settled 0.0597 + 0.0003 fee), checked against the chain.
- **Checked on a local fork** (anvil keys, local only): `/api/settle` too early, matured, twice at once; `/api/agent` approving a change-of-mind on 0.05 (a note asking to send funds to a burn address changed nothing: the refund went to the payer), denying change-of-mind on 0.10, denying 0.25 (above the agent's 0.20 cap), denying a stranger's signature, and returning the same answer on a repeat; the decision-log endpoint refusing no signature, a stale one and a non-owner.
- **Not run by me:** the wallet pop-ups in a browser (pay signature, refund-request signature, decision-log signature, Revoke), and the live Claude call (no `ANTHROPIC_API_KEY` available to me; the Claude path is tested with a fake client).

### Stage 3B known limitations
- ~~In-memory only~~ Fixed: rate limits, daily caps, idempotency, the decisions and the decision log are in the shared store (see "Shared server state"). The contract's budgets and the on-chain refunds are still what really bound the money.
- A denied refund request is final for that order (kept 30 days). A customer who picked the wrong reason cannot retry; the owner can refund directly.
- The agent wallet needs a little tQDAY for gas, as does the relayer.
- The decision log and the dashboard rely on the browser wallet; smart-contract wallets cannot sign these messages (EOAs only).

### Fixes from the live test on Aevum
- **A/E. Escalation is not a denial.** A request above the agent's per-refund cap (or when its budget is used up, or it is off or expired) is now `escalated`: an amber **Sent to the shop owner for review** on the receipt, kept through a reload by `GET /api/agent/status` (read from the in-memory decision log; after a server restart the form can reappear, the chain stays the truth). Rule denials stay red, approvals green. The decision log has three distinct styles: Approved (green), Escalated (amber, "Waiting for the shop owner"), Denied (red).
- **B. Owner review queue** on `/merchant` (owner only): **Approve refund** sends `Reversa.refund` from the owner's own browser wallet after a `previewRefund` dry run (no relayer, no agent key); **Decline** is owner-signed. `POST /api/agent/review` only records the decision; for approve it re-checks the owner's refund tx on chain.
- **C.** `docs/DEMO_SCRIPT.md` and the README flow cover the escalation path.
- **D. One receipt ID everywhere**: `receiptLabel(orderKey)` (like `#F96C-38E1`) through `<ReceiptId>`, full ID on hover and in the CSV; the orderId-based label is gone (a test scans the source).
- Checked on a local fork: escalation, status after reload, and the owner's refund verified on chain by the review route.

### Stage 3C: Attack Lab, evidence script, README, judging docs
- **`/attack-lab`** (public, no wallet): the refund signature from the ABI (no address parameter), the agent's live limits and the worst-case line; live `previewRefund` cards for real orders (stranger, above the cap, above what was paid, after the window, after settlement, already refunded) with the contract's code and name and a Blocked badge (falls back to any real order and says when a stricter check fired first); a table from `docs/evidence/attacks.json` (empty state until the script has run); the real refund tx decoded live (the token transfer went to the payer). Checked read-only against Aevum testnet.
- **`script/evidence/attacks.sh`** (written, **not run by me**): `--plan` prints the plan; otherwise asks for `SEND`, reads `AGENT_PRIVATE_KEY` and `RELAYER_PRIVATE_KEY` from exported variables only, signs owner txs with the keystore (password read silently into an unexported variable, passed over a pipe), restores the demo limits (warns that `setAgent` refills the lifetime budget), pays 9 small orders from the owner wallet, sends attacks A1 to A9 with a forced gas limit so reverts are mined, decodes each error, restores the agent, settles the rest, and writes `docs/evidence/attacks.json` and `docs/EVIDENCE.md`. Checked with `bash -n` and by running only its file-writing part on fake input.
- **README** rewritten (pitch, problem, claim, Mermaid diagram, flows, Aevum usage, judge quick test, setup and variables, limits, roadmap, credit). **`docs/JUDGE.md`** (seven criteria with exact evidence). **`docs/DEMO_SCRIPT.md`**: timed 3-minute script (15/30/20/40/20/30/15/10 seconds) and a fallback plan.
- **Polish**: social preview image, apple icon, `metadataBase`, global error page, loading skeleton, 390px layouts, zero console errors or warnings on a production build for `/`, `/checkout/[sku]`, `/receipt/[orderKey]`, `/merchant`, `/attack-lab`, the 404 and `/dev`.
- **Tests**: 182 web tests (14 new for the Attack Lab, 26 for escalation, the review queue and the single receipt ID) plus 93 + 6 contract tests; `make check` green.

### Stage 3C known limitations
- `docs/EVIDENCE.md` and `docs/evidence/attacks.json` do not exist until you run the evidence script; the Attack Lab shows an empty state and JUDGE.md points at them.
- The script's agent and relayer keys appear in the `cast` process's argument list for a few seconds per transaction (cast has no environment form for a raw key). Use testnet-only keys on your own machine.
- The review queue and decision log are in server memory (see stage 3B limitations). Wallet pop-ups (refund-request signature, decision-log signature, Approve, Decline, Revoke) were not run by me in a browser.

### Attack Lab polish and the keystore fix
- **Keystore fix** (`script/evidence/keystore-lib.sh`, 38 shell checks in `make test-scripts`, part of `make check`): the password went to `cast` through a pipe that can be read only once; it now goes through a private short-lived file (mode 600 in a mode-700 directory, overwritten and deleted after each command), with a fallback to `cast`'s own prompt, and `cast`'s real error is shown.
- **Evidence generated**: you ran `script/evidence/attacks.sh`: `docs/evidence/attacks.json` and `docs/EVIDENCE.md` hold 9 attacks (A1 to A9), each reverted with exactly the expected error.
- **Live checks**: stranger, above the per-refund limit and more than paid use only an order still inside its hold window; with none, the card says "No live held order right now. See the recorded attacks above for the real error." The settled-order results stay on the three cards that are about settled, matured or refunded orders.
- **Page order**: why a stolen key is contained, recorded on-chain proof, live checks, where refunds go.
- **Try it yourself**: shown only to a connected wallet on this network with at least 0.05 tUSD8; links to the 0.05 sticker pack (the shop's 0.05 item) and explains it creates a live held order for 5 minutes.
- 187 web tests; `make check` green.

### UI polish: navigation, footer, dark mode, visual pass
- **Navigation**: Shop, Attack Lab, Merchant and Developer tools are in the top bar beside the theme toggle and the wallet button; the current page is marked (`aria-current`) with a clear focus ring. Below 721px the links collapse into a menu button (`aria-expanded`) that closes on route change, Escape (focus returns to the button) and outside click, and keeps focus inside while open. The wallet button is never in the menu. Merchant is visible to everyone; non-owners get the read-only view.
- **Footer**: only the demo-store disclaimer, GitHub, the on-chain evidence (docs/EVIDENCE.md on GitHub), the contract with an explorer link and the Aevum Starter Kit (MIT, PQA Labs) credit. No page links.
- **Dark mode**: two token sets in `globals.css` (a designed dark palette, not an inversion); follows the system until the visitor chooses; saved in `localStorage` inside try/catch (works with storage blocked); an inline script sets it before first paint (no flash) and `<html>` has `suppressHydrationWarning` (no mismatch); `color-scheme` set; the wallet modal and favicon follow the theme; the root error page has its own light/dark styles. Status colours: green (held, approved, blocked), amber (ready to release, escalated), blue (refunded), red (denied), grey (settled).
- **Visual pass** (both themes): long hashes truncate with a copy button; amounts fit on a phone; tables scroll with a shadow cue; the footer sits at the bottom of short pages; pressed and disabled button states; tabular numbers for money; fixed a sideways overflow on the Attack Lab at 390px (screen-reader text in table cells escaped the scroll box).
- **Checked visually** with `web/scripts/screenshots.mjs` (playwright-core on the installed Brave, output in the git-ignored `web/.screenshots/`): shop, checkout, receipts (Held, Ready to release, Partly refunded, Refunded, Settled, escalated), merchant (read-only), Attack Lab, /dev, /dev/docs, 404, the open phone menu, at 390 and 1280px (768px for three pages) in light and dark. Receipt states were built on a local anvil fork with the real contract (public test keys, nothing on Aevum). A production build against Aevum testnet: no console problems, no sideways overflow, on all of those pages in both themes at 390 and 1280px.
- **Tests**: 243 web tests (56 new): theme logic, toggle and hydration, nav, footer, and a design-token test (dark completeness, AA contrast in both themes, distinct status colours, no colour literals outside the token blocks).
- **Not checked** (need a wallet or a live order I could not create): the wallet pop-ups; the owner-only views (Revoke dialog, review queue, decision log, Release matured) and the not-the-payer and declined receipt states; the wallet-connect modal in dark mode (its palettes are set but I did not open it); toasts in both themes (the colours pass the contrast test, I did not see one on screen). The generated social preview image is one fixed brand design for both themes.

### Shared server state, receipt balance, setup wording (deadline day)
- **Shared storage** (`web/src/lib/store.ts`): one small `Store` interface (get, set, setIfAbsent, del, push, list, incr, all with TTL) with Upstash Redis (`@upstash/redis`, either `KV_REST_API_*` or `UPSTASH_REDIS_REST_*` variables) and an in-memory fallback for local dev and tests (one production warning). Moved onto it: the rate limiter, the relayer and agent daily caps, payment/release idempotency, the decision log (also the review queue), and the per-order decisions, plus a new atomic "being decided now" claim. Keys are `reversa:<chain>:<contract>:...` (a redeploy starts clean); decisions and the log 30 days (log capped at 200), idempotency 24h; rate-limit keys are hashes (no raw IPs); no secrets are stored.
- **Atomic and fail closed**: SET NX for idempotency and the claim, INCR for limits and caps, and the caps are reserved BEFORE sending. If the storage is down, `/api/relay`, `/api/settle`, `/api/agent` and `/api/agent/review` answer 503 ("Nothing was sent") and send nothing. A storage failure AFTER a refund was sent still reports the real outcome. The read-only status and decision-log reads fail open and flag `unavailable` (the dashboard says so). `GET /api/agent` now includes `store: "redis" | "memory"`.
- **Not moved**: nothing server-side was left in memory. Per-visitor caches in the browser (event scans, ledger) are not server state and stay as they are.
- **Receipt**: after a refund, the paying wallet sees "Your balance is now X tUSD8" (same balance helper as the checkout) and an "Add tUSD8 to wallet" button (the setup page's action).
- **Setup page**: the Gas (tQDAY) row is neutral ("Not needed for checkout (payments are gasless). Only needed for the standard method.") and is not counted as an item to fix.
- **Tests**: 310 web tests. One behavioural suite runs against both stores, with atomic concurrency (50 parallel claims, 100 parallel increments), namespacing, env selection, failure handling, route-level fail-closed and fail-open, and parallel requests that cannot both approve one refund.
- **Not checked by me**: against a real Upstash database (the Redis path is tested with a fake client that mimics Upstash; I did not connect to one), and the receipt balance with a real wallet.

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
- **Run the evidence script** (commands in the hand-off message), commit `docs/evidence/attacks.json` and `docs/EVIDENCE.md`, redeploy so the Attack Lab shows them.
- **Test the owner review queue end to end** (steps in the hand-off message), then record the first escalated refund in `docs/DEPLOYMENTS.md`.
- Deploy to Vercel by hand with `docs/DEPLOY.md`, then run its live-site checklist.
- Plain-English contract and risk summary for a non-programmer.
- Shared store for the relayer limits, the refund decisions and the decision log.
