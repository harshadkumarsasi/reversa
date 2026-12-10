# Reversa: contract spec v1

Reversa is a merchant checkout on QDay Aevum testnet (chain 44005, token tUSD8) with an AI refund agent.

- Customers pay in tUSD8, gasless if they like.
- The money sits in the contract for a **hold window**.
- Inside the window the merchant, or a **limited agent key**, can refund. A refund always goes back to the original payer. There is no recipient parameter anywhere.
- After the window anyone can **settle** the order, which pays the merchant.

The one claim to prove with tests and a live demo: a hijacked agent cannot send money anywhere except back to the person who paid, cannot return more than they paid, and cannot exceed its budget.

## 0. Ground rules for the builder

- Read `contracts/src/Checkout.sol` and `contracts/test/Checkout.t.sol` first. Reuse its gasless pattern (`receiveWithAuthorization`, nonce bound to the order).
- Do NOT edit `Checkout.sol`. Add `contracts/src/Reversa.sol`, its tests, and a deploy script beside it.
- Solidity with `evm_version = "shanghai"`. OpenZeppelin v5.0.2 is fine. Use the non-transient `ReentrancyGuard`.
- Single merchant per deployment (the `owner`). Multi-merchant is roadmap, not v1.
- Amounts are tUSD8 base units (6 decimals). 1 tUSD8 = 1_000_000.
- Follow AGENTS.md. If anything here conflicts with how the kit actually works, stop and ask.

## 1. Roles

| Role | Who | Can do |
|---|---|---|
| owner | the merchant | refund, settings, set/revoke agent, pause, unpause |
| agent | one address set by the owner | refund only, within its limits |
| payer | the customer | pays; receives refunds |
| anyone | relayers, bots | submit gasless payments, settle matured orders |

The agent can never call an owner function and can never change its own limits.

## 2. Data

```
orderKey = keccak256(abi.encode(payer, orderId))

struct Order {
  address payer;
  uint256 amount;       // total paid
  uint256 refunded;     // cumulative refunds
  uint64  paidAt;
  uint64  releaseAt;    // paidAt + holdSeconds at payment time
  bool    settled;
}
```

Keying by `(payer, orderId)` stops front-running: nobody can block a customer's order by paying the same `orderId` first with a dust amount.

Config set in the constructor and changeable by the owner: `token`, `owner`, `payout` (where merchant money goes), `holdSeconds`, `feeBps` (maximum 500 = 5%), `feeRecipient`, `paused`.

Agent config: `agent`, `agentExpiry`, `perRefundMax`, `dailyBudget`, `totalBudget` (§11), plus a rolling window (`windowStart`, `windowSpent`) that resets once 24 hours have passed.

## 3. Functions

### Payments (blocked while paused)

- `pay(bytes32 orderId, uint256 amount)`: payer is `msg.sender`; pulls tUSD8 with `transferFrom`.
- `payWithAuthorization(bytes32 orderId, address payer, uint256 amount, uint256 validAfter, uint256 validBefore, uint8 v, bytes32 r, bytes32 s)`: callable by anyone (the relayer). The EIP-3009 nonce must equal `authNonce(payer, orderId)` = `keccak256(abi.encode(address(this), payer, orderId))` (see §11). Pulls with `receiveWithAuthorization(payer, address(this), ...)`.

Both: revert on `amount == 0` or if the order already exists. They store the order with `releaseAt = now + holdSeconds` and emit `Paid(orderKey, orderId, payer, amount)`.

### Refund

`refund(bytes32 orderKey, uint256 amount, uint8 reason)`

Checks, in this exact order, so the first failure names the error:

1. Caller is `owner` or the configured `agent`, otherwise `NotAuthorized`.
2. If the caller is the agent: not revoked (`AgentNotSet`), not expired (`AgentExpired`), contract not paused (`Paused`).
3. Order exists (`OrderNotFound`).
4. Order not settled (`AlreadySettled`).
5. `block.timestamp < order.releaseAt` (`HoldWindowClosed`).
6. `amount > 0` (`ZeroAmount`).
7. `amount <= order.amount - order.refunded` (`RefundExceedsPaid`).
8. If the caller is the agent: `amount <= perRefundMax` (`PerRefundCapExceeded`).
9. If the caller is the agent: rolling 24h spend plus `amount <= dailyBudget` (`DailyBudgetExceeded`). Reset the window first if 24h have passed.
10. If the caller is the agent: lifetime spend plus `amount <= totalBudget` (`TotalBudgetExceeded`, §11).

Effects: `refunded += amount`, add to the agent's window spend if the caller is the agent, `token.transfer(order.payer, amount)`, emit `Refunded(orderKey, payer, amount, reason, msg.sender)`.

The owner is exempt from the agent limits (8 and 9) but not from the hold window or the paid amount.

`reason` is informational only: 0 other, 1 defective, 2 not as described, 3 duplicate charge, 4 not delivered, 5 customer changed mind.

### Settle

`settle(bytes32 orderKey)`: callable by anyone once `block.timestamp >= releaseAt`.

- Reverts if the order is missing, already settled (`AlreadySettled`), still held (`HoldWindowOpen`), or nothing is left (`NothingToSettle`).
- `net = amount - refunded`, `fee = net * feeBps / 10_000`. Pays `net - fee` to `payout` and `fee` to `feeRecipient`. Marks it settled. Emits `Settled`.

### Owner functions

- `setAgent(address agent, uint64 expiry, uint256 perRefundMax, uint256 dailyBudget, uint256 totalBudget)` (§11)
- `revokeAgent()`: takes effect immediately.
- `setHoldSeconds(uint32)`: applies to new orders only.
- `setFee(uint16 bps, address recipient)`: bps at most 500.
- `setPayout(address)`
- `pause()` and `unpause()`: pause blocks payments and agent refunds. Owner refunds still work.

### Views

- `orderKeyOf(address payer, bytes32 orderId)`
- `orderOf(bytes32 orderKey)`
- `statusOf(bytes32 orderKey)`: None, Held, PartiallyRefunded, Refunded, Settled.
- `agentBudgetRemaining()`
- `previewRefund(address caller, bytes32 orderKey, uint256 amount) returns (uint8 code)`: runs the same checks in the same order without changing state. 0 means OK. Each error above has a stable numeric code. The app and the agent use it to explain refusals in plain language before spending gas.

## 4. Events

`Paid`, `Refunded`, `Settled`, `AgentSet`, `AgentRevoked`, `ConfigChanged`, `PausedSet`.

Index `orderKey` on the payment events. These events are the receipts, so keep them complete.

## 5. Invariants (write these as Foundry invariant or fuzz tests)

1. Every refund transfer goes to `order.payer`. Nothing else is ever a recipient of a refund.
2. For every order, `refunded <= amount`.
3. A settled order can never be refunded.
4. Within each budget window, agent spend never exceeds `dailyBudget` (see §11 for the window-boundary limitation). Lifetime agent spend never exceeds `totalBudget`.
5. Total tUSD8 paid out (refunds + settlements + fees) never exceeds total paid in, and the contract's token balance is at least the sum of unsettled, unrefunded amounts.
6. The EIP-3009 authorization is bound to one `(payer, orderId)`. It cannot mark a different order as paid and cannot be replayed.
7. Fees never exceed 5% of the settled amount.

## 6. Tests to write

Unit tests for every error code above, plus:

- Pay (standard) and pay (gasless, with a real signature) create the same order.
- Paying the same order twice reverts; a different payer with the same `orderId` does not collide.
- Full refund, partial refunds that add up, and refunding after a partial refund.
- Agent cannot exceed `perRefundMax`; many small refunds cannot exceed `dailyBudget`; the window resets after 24h (use `vm.warp`).
- Revoked agent, expired agent, wrong caller, paused contract.
- Refund after the hold window reverts; settle before the window reverts.
- Settle after a partial refund pays the correct remainder minus fee, to the right addresses.
- A refund to anyone other than the payer is impossible. Prove it with a fuzz test that checks the recipient balance changes.
- An agent calling any owner function reverts.
- `previewRefund` returns the same code that the real call would revert with.
- A fork test against the real tUSD8 (follow `contracts/test/fork/AevumFork.t.sol`): gasless pay, refund, then settle.
- Gas numbers printed for pay, payWithAuthorization, refund and settle (for the README).

## 7. Deployment

- `script/DeployReversa.s.sol`, using `--legacy`. Constructor arguments: `token`, `owner`, `payout`, `holdSeconds`, `feeBps`, `feeRecipient`.
- Make the hold window short for the demo (for example 300 seconds) and document that production would use days.
- Add `make deploy-reversa-fork` and `make deploy-reversa-aevum` targets modelled on the existing ones.

## 8. Not in v1 (do not build)

Multi-merchant, merchant-signed price quotes, token allowlists, upgradeability, account abstraction, ERC-8004. List them in the README roadmap.

Known limitation to document: the contract does not know prices. The app must compare the paid amount with the expected price before delivering goods.

## 9. Definition of done

- `make check` passes, including the Shanghai opcode check.
- Fuzz tests run at least 256 times and the invariants above pass.
- The fork test against the real tUSD8 passes.
- A short plain-English summary of the contract and its risks, written for a non-programmer.

## 10. Decisions (v1.1, agreed with the owner, these override anything above that conflicts)

1. **`previewRefund` codes.** 0 `OK`, 1 `NotAuthorized`, 2 `AgentNotSet`, 3 `AgentExpired`, 4 `Paused`, 5 `OrderNotFound`, 6 `AlreadySettled`, 7 `HoldWindowClosed`, 8 `ZeroAmount`, 9 `RefundExceedsPaid`, 10 `PerRefundCapExceeded`, 11 `DailyBudgetExceeded`. Each code has a custom error with the same name. `refund` reverts with exactly the error that `previewRefund` names.
2. **Agent on/off.** The contract stores the `agent` address plus an `agentActive` bool. `revokeAgent()` sets `agentActive = false` (the address is kept for the record). In `refund`: if `msg.sender` is neither `owner` nor `agent` → `NotAuthorized`; if `msg.sender == agent` and `!agentActive` → `AgentNotSet`.
3. **`setAgent()`** sets `agentActive = true` and resets the budget window: `windowStart = now`, `windowSpent = 0`.
4. **`agentBudgetRemaining()`** is a read-only view: `dailyBudget` if the 24h window has expired, otherwise `dailyBudget - windowSpent` (never below 0).
5. **Constructor.** No agent set, not paused. Reverts `ZeroAddress` for a zero `token`, `owner`, `payout` or `feeRecipient`. `feeBps <= 500`. `holdSeconds` between 60 seconds and 30 days.
6. **Setters.** `setHoldSeconds` uses the same 60s–30d bounds. `setPayout` and `setFee` revert `ZeroAddress` on a zero address. (v1.3: they also revert `SelfRecipient` for the Reversa contract's own address, see §12.8.)
7. **`statusOf`.** `None` if the order does not exist; else `Settled` if settled; else `Refunded` if `refunded == amount`; else `PartiallyRefunded` if `refunded > 0`; else `Held`.
8. **Fully refunded orders** are never marked settled; `settle()` on them reverts `NothingToSettle`.
9. **Safety plumbing.** Non-transient OpenZeppelin `ReentrancyGuard`; `SafeERC20` for every token transfer.
10. **Events.**
    - `Paid(bytes32 indexed orderKey, bytes32 orderId, address indexed payer, uint256 amount)`
    - `Refunded(bytes32 indexed orderKey, address indexed payer, uint256 amount, uint8 reason, address indexed by)`
    - `Settled(bytes32 indexed orderKey, uint256 toMerchant, uint256 fee)`

## 11. Changes in v1.2 (agreed with the owner, these override anything above that conflicts)

### 11.1 Budget window: invariant 4 reworded, known limitation
The agent's daily budget uses a **fixed 24h window**, not a sliding one. The window starts at `setAgent` (or at the first agent refund after the previous window ended) and lasts 24h; then `windowSpent` restarts at 0.

**Known limitation:** an agent can spend its full `dailyBudget` just before a window ends and its full `dailyBudget` again just after, so up to **2 × `dailyBudget` in a short time**. Invariant 4 therefore says "within each budget window", not "in any 24h period". The lifetime cap below bounds the total damage regardless.

### 11.2 Agent lifetime cap
- `setAgent(agent, expiry, perRefundMax, dailyBudget, totalBudget)` gains `totalBudget`. The contract tracks `totalSpent`.
- `setAgent` resets `totalSpent = 0` (a new agent config starts a new lifetime budget), as it resets the daily window.
- Refund check 10 (agent only, after the daily check): `totalSpent + amount <= totalBudget`, else `TotalBudgetExceeded`.
- `previewRefund` code **12 `TotalBudgetExceeded`**, with a matching custom error.
- `agentBudgetRemaining()` = the smaller of (what is left in the current daily window) and (`totalBudget - totalSpent`, never below 0).
- `AgentSet` event: `AgentSet(address indexed agent, uint64 expiry, uint256 perRefundMax, uint256 dailyBudget, uint256 totalBudget)`.
- The owner is exempt, as with the other agent limits.

### 11.3 Gasless nonce includes the contract address
- EIP-3009 nonce = `keccak256(abi.encode(address(this), payer, orderId))`, exposed as the view `authNonce(address payer, bytes32 orderId)`.
- `orderKey` is unchanged: `keccak256(abi.encode(payer, orderId))`.
- Why: a second deployment (or a redeploy) can reuse an `orderId` for the same payer without hitting an already-used nonce. The signature is still bound to this contract twice: by the nonce and by the signed `to`.

### 11.4 Choices confirmed where the spec was silent
1. `token` and `owner` are set in the constructor and cannot be changed (no setters; §3's function list is the authority over §2's "changeable").
2. An agent counts as expired once `block.timestamp >= agentExpiry`.
3. `setAgent(address(0), ...)` reverts `ZeroAddress`. Owner-only functions revert `NotAuthorized` for anyone else. Paying an existing order reverts `AlreadyPaid`. `settle` checks, in order: `OrderNotFound`, `AlreadySettled`, `HoldWindowOpen`, `NothingToSettle`. `ConfigChanged(payout, holdSeconds, feeBps, feeRecipient)` is a full snapshot, also emitted by the constructor.
4. Fee and payout are read at settle time, so an owner change also applies to orders still on hold. The fee stays capped at 5%.

### 11.5 Deployment env vars
`script/DeployReversa.s.sol` reads `OWNER` (default: deployer), `PAYOUT` (default: `OWNER`), `FEE_RECIPIENT` (default: `PAYOUT`), `FEE_BPS` (default 0) and `HOLD_SECONDS` (default 300, demo only). The token is always the real tUSD8. It only runs on chain 44005 or 440050 and refuses anvil's public accounts on 44005. Keys come only from the Foundry keystore (`--account`).

## 12. Audit outcome and threat model

An adversarial audit (`docs/AUDIT.md`, with a status table for every finding) found **no Critical or High issues**: refunds always go to the payer, never above the amount paid, never above the agent's limits, and the contract never pays out more than it took in. What follows is what the audit made explicit about the *edges* of that claim. Operators must read this before going live.

### 12.1 Worst case of a stolen agent key = `totalBudget`
A thief holding the agent key can refund at most `totalBudget` per agent configuration (and at most 2 × `dailyBudget` in a short time at a window boundary, §11.1, always within `totalBudget`). **Set `totalBudget` to what the merchant can afford to lose.** Keep `perRefundMax` and `dailyBudget` small, so the owner has time to notice and revoke.

### 12.2 The agent-as-customer attack (audit M-1)
"Refunds only go back to the payer" does not mean "no loss". The thief can also *be* a customer: pay for goods from their own wallet, receive the goods, then refund their own orders with the stolen agent key while the hold window is open. The money goes "back to the payer" exactly as promised, but the payer is the thief, and the merchant has lost the goods.
- There is deliberately **no "agent cannot be a payer" rule**. It would not help: the thief simply pays from a second wallet and uses the agent key only to refund.
- The loss is bounded by §12.1. Off-chain mitigations: ship (high-value) goods only after `settle`, and watch agent refunds that go to recent buyers.

### 12.3 Budget burn, and the owner's escape hatch (audit L-2)
A thief can also use up the agent's budget on throwaway orders of their own (costing only gas), so genuine refunds by the agent get refused with codes 11/12. No money is lost. **Escape hatch:** the owner calls `revokeAgent()` (effective at once) and refunds customers directly. Owner refunds ignore all agent limits, and are subject only to the hold window and the amount paid.

### 12.4 `setAgent` refills the lifetime budget: do not automate renewal (audit L-1)
`setAgent` resets `totalSpent` to 0 (§11.2), even if it is only called to extend `expiry`. "Lifetime" therefore means "since the last `setAgent`". **Never automate `setAgent`** (for example a cron that renews expiry): it would turn the lifetime cap into a periodic refill. Renew by hand, after checking what the agent spent.

### 12.5 tUSD8 is upgradeable and can blacklist addresses (audit L-3, I-7)
tUSD8 is a USDC-style token behind an upgradeable proxy, with live admin, pauser and blacklister roles. Reversa cannot control any of them.
- A **blacklisted payer** cannot be refunded on-chain (the token reverts), although `previewRefund` still returns 0. The order can still be settled.
- A **blacklisted `payout` or `feeRecipient`** makes every `settle` revert until the owner calls `setPayout` / `setFee`.
- If **Reversa itself is blacklisted, or the token is paused**, everything freezes. Nothing in the contract can fix that.
- A token upgrade could change transfer behaviour (for example add a transfer fee), which would break the accounting.

### 12.6 The owner is immutable (audit I-8, I-11)
`owner` is set once in the constructor and cannot be transferred. The owner key can redirect all future settlements (`setPayout`), so it is the most valuable key in the system, and a lost owner key cannot be replaced. Choose it carefully at deploy time (a hardware wallet), and double-check `OWNER` before broadcasting: it is permanent. **Roadmap:** a multisig owner and two-step ownership transfer.

### 12.7 Tokens sent directly to the contract are stuck (audit I-6)
Only `pay` / `payWithAuthorization` create orders. tUSD8 transferred straight to the Reversa address (not through `pay`) belongs to no order and cannot be moved out: there is no sweep function, by design (it would be a new feature and a new risk).

### 12.8 Change made after the audit (v1.3, audit L-4)
The constructor, `setPayout` and `setFee` revert **`SelfRecipient`** if `payout` or `feeRecipient` is the Reversa contract's own address. Otherwise settled money would be "paid" to the contract itself and locked for good.
