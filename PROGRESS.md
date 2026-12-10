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

## Known limitations (to carry into the README)
- **Budget window boundary:** up to 2 × `dailyBudget` can go out in a short time across a window boundary. The per-refund cap and the lifetime `totalBudget` bound it.
- The contract does not know prices. The app must compare the paid amount with the expected price before delivering.
- Fee and payout are read at settle time, so changes apply to orders still on hold (fee capped at 5%).

## Next (stage 3, not started)
- Plain-English contract and risk summary for a non-programmer.
- README: PQA Labs credit, Reversa section, roadmap (SPEC §8), known limitations, gas table, deploy instructions.
- Deploy to Aevum testnet (you run `make deploy-reversa-aevum ACCOUNT=...`), then record the address, commit hash and tx hashes in the README.
- Relayer and agent app work (per CLAUDE.md relayer rules).
