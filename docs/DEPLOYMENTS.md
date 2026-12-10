# Deployments

Aevum testnet only (chain 44005). Contract verification on the explorer does not work, so this file is the record.
Explorer: <https://explorer-test.qday.info>. Token: tUSD8 `0x456569838f1d43009A91ebA4263147Afd7233483` (6 decimals).

## Reversa

| | |
|---|---|
| Contract | `0x33648b39DB3Ed349d05337aeFFD40866DDD0f80D` |
| Chain | Aevum testnet, 44005 |
| Deploy tx | `0xade09d0c4f99e5bf90a34b9f6f5a16b89e7ce4b6a6b3645bc6525b4fe9915ea6` |
| Deploy block | 5343581 (2026-12-10 09:24:18 UTC) |
| Deployer | `0xc72C940d8678053EE36e1844b1Df71A9c6041301` (the owner) |
| Commit deployed | `86c3c6ca32fbba27a10b417161525f8733259c1f` (`86c3c6c`) |
| Transaction type | legacy (type 0) |

**Which commit.** The deploy transaction's input starts with the creation bytecode compiled from commit
`86c3c6c`, followed by the constructor arguments. `contracts/src/Reversa.sol` was last changed in
`900bb8a` (`900bb8a2b56c88d10cde668ab6ebadeb96657046`) and is identical in `86c3c6c`, so either commit builds the deployed code. Anyone can
repeat the check: `forge build`, then compare `contracts/out/Reversa.sol/Reversa.json` `.bytecode.object` with
`cast tx <deploy tx> input --rpc-url https://rpc-test.qday.info`; the input should start with it.

### Settings

Read back from the chain on 2026-12-10 with `cast call` (and the constructor arguments decoded from the deploy transaction).

| Setting | Value |
|---|---|
| token | tUSD8 `0x456569838f1d43009A91ebA4263147Afd7233483` |
| owner (immutable) | `0xc72C940d8678053EE36e1844b1Df71A9c6041301` |
| payout | `0xc72C940d8678053EE36e1844b1Df71A9c6041301` |
| feeRecipient | `0xc72C940d8678053EE36e1844b1Df71A9c6041301` |
| feeBps | 50 (0.5%) |
| holdSeconds | 300 (5 minutes, demo only; production would use days) |
| paused | false |

### Refund agent

| Setting | Value |
|---|---|
| agent | `0xd0B6F74D8D9d0FB1C055C899B4c60404E7cE1451` |
| perRefundMax | 0.2 tUSD8 (200000) |
| dailyBudget | 0.5 tUSD8 (500000) |
| totalBudget | 1.0 tUSD8 (1000000) |
| expiry | 1797759042 = 2026-12-20 09:30:42 UTC (10 days) |
| active | true |
| totalSpent at time of writing | 0 |

### Transactions

| What | Tx | Block |
|---|---|---:|
| Deploy Reversa | `0xade09d0c4f99e5bf90a34b9f6f5a16b89e7ce4b6a6b3645bc6525b4fe9915ea6` | 5343581 |
| First `setAgent` (3 day expiry: 1797154104 = 2026-12-13 09:28:24 UTC) | `0xf067d5b0c48128eb50159127395e29e91901d061636340a656b9a0a38d7fd65e` | 5343768 |
| Current `setAgent` (10 day expiry: 1797759042) | `0x7e76a1b8a03bfd9e2dff00dbddcb4c5b8a9b8e936dc9f6af2cc269b24a125559` | 5343854 |

All three succeeded (status 1) and were sent as legacy transactions. Both `setAgent` calls used the same limits
(0.2 / 0.5 / 1.0 tUSD8); only the expiry differs. As SPEC.md §12.4 says, each `setAgent` resets the agent's budgets, and `setAgent` should never be automated.

## Not deployed

The relayer and refund-agent wallets are plain keys held by the web server (`RELAYER_PRIVATE_KEY`, `AGENT_PRIVATE_KEY`). Their addresses are not recorded here. The agent address above is the on-chain `agent`.
