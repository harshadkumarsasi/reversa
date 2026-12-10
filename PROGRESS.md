# Progress

## Done

- **SPEC.md §10**: recorded the v1.1 decisions (refund codes, agent on/off switch, budget window, constructor/setter bounds, status rules, events).
- **Stage 1: `contracts/src/Reversa.sol`**: pay, payWithAuthorization (EIP-3009 nonce = orderKey), refund (11 checks in spec order, shared with `previewRefund`), settle, owner functions, views, events.
- **`contracts/test/Reversa.t.sol`**: 56 tests, all passing (53 unit + 3 fuzz at 256 runs). They cover every refund error code (preview and real call agree), the check order, pay/gasless parity, replay and binding, partial/full refunds, agent caps and the 24h reset, revoke/replace, agent and stranger blocked from owner functions, settle maths and fees, and setter validation.
- `make check` green: build, Shanghai opcode check, unit tests, fork tests (existing Checkout), typecheck.

## Small choices made where the spec was silent

- `token` and `owner` are fixed at deploy time. SPEC §2 calls them "changeable", but §3 lists no setter for them, so I followed §3.
- An agent counts as expired once `block.timestamp >= agentExpiry`.
- `setAgent(address(0), ...)` reverts `ZeroAddress`.
- Owner-only functions revert `NotAuthorized`.
- Paying twice reverts `AlreadyPaid`; settle checks run in this order: `OrderNotFound`, `AlreadySettled`, `HoldWindowOpen`, `NothingToSettle`.
- `ConfigChanged(payout, holdSeconds, feeBps, feeRecipient)` is a full snapshot, also emitted by the constructor.
- The fee and payout address are read at settle time, so an owner change applies to orders still on hold. The fee stays capped at 5%.

## Open questions (need an answer before stage 2)

1. **Invariant 4 vs. the budget window.** The window is a fixed 24h block that restarts after it ends (decisions 3/4). An agent can spend the full budget just before a window ends and again just after, so up to 2 × `dailyBudget` within a few seconds. "Never exceeds dailyBudget in *any* 24h window" therefore cannot hold. Options: (a) reword invariant 4 to "per budget window", or (b) switch to a true sliding window, which is more complex.
2. **Nonce without the contract address.** The spec makes the EIP-3009 nonce `keccak256(payer, orderId)`. The starter kit's Checkout also mixes in the contract address. Funds are safe either way, because the signature also names this contract as `to`. The catch: if two Reversa deployments (or a redeploy) reuse the same `orderId` for the same payer, the second gasless payment fails because the nonce is already used. Keep as specced (the app must use unique order ids), or add `address(this)` to the key?

## Next (stage 2, not started)

- Invariant/handler tests for SPEC §5 (1–7).
- Fork test against real tUSD8: gasless pay, then refund, then settle.
- Gas numbers for pay / payWithAuthorization / refund / settle.
- `script/DeployReversa.s.sol` and `make deploy-reversa-fork` / `deploy-reversa-aevum`.
- Plain-English contract and risk summary; README credit and roadmap.
