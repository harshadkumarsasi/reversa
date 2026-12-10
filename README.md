# Reversa

**A merchant checkout on QDay Aevum testnet where refunds are protected by the contract, not by trust.** Customers pay in tUSD8 (gasless, one signature).
The money waits in a smart contract for a short hold window. In that window the merchant, or a *limited* AI refund agent, can send it back, and
a refund can only ever go back to the wallet that paid. If a refund is bigger than the agent may send, it is escalated to the owner, who approves it from their own wallet.
After the window, anyone can release the payment to the shop.

> **Try it with no funds and no wallet:** open the **Attack Lab** (`/attack-lab`) and the read-only **Merchant dashboard** (`/merchant`). See [Judge quick test](#judge-quick-test-no-funds).

## The problem

Refund automation is attractive (faster, cheaper support) and dangerous: whoever holds the "refund key" can be tricked, hacked or prompt-injected into sending money
to the wrong place. A normal payment flow cannot bound that damage. Giving an AI agent a hot key with unlimited refund power is a non-starter for a merchant.

## The solution, and the one claim

Reversa moves the safety out of the agent and into the contract. The claim, proven by tests, a live demo and on-chain evidence:

> **A hijacked refund agent cannot send money anywhere except back to the person who paid, cannot return more than they paid, and cannot exceed its budget.**

How the contract makes that true:

- `refund(bytes32 orderKey, uint256 amount, uint8 reason)` has **no recipient argument**. The contract pays the order's original payer, whoever calls it.
- Refunds are capped by what was paid, only inside the hold window, and (for the agent) by a **per-refund**, a **daily** and a **lifetime** budget that only the owner can set.
- The owner can revoke the agent in one transaction; the owner key is immutable and never lives on a server.
- Everything is a plain-language, checkable state: `previewRefund` is a free dry run of the same checks, and the app explains every refusal in plain words.

The **worst case of a stolen agent key is its lifetime budget** (0.2 / 0.5 / 1.0 tUSD8 in the demo), paid only to customers who paid. See [Limitations and threat model](#limitations-and-threat-model).

## Architecture

```mermaid
flowchart LR
  C[Customer wallet] -- "signs EIP-3009 (no gas)" --> W[Web app: Next.js]
  W -- "POST /api/relay" --> R[Relayer key]
  R -- "payWithAuthorization" --> K[(Reversa contract<br/>Aevum testnet)]
  C -- "request refund (signed)" --> W
  W -- "/api/agent" --> P{Rules engine<br/>+ optional Claude veto}
  P -- "previewRefund = 0" --> A[Agent key]
  A -- "refund(orderKey, amount, reason)" --> K
  P -. "above the agent's limits" .-> Q[Owner review queue]
  O[Owner wallet] -- "Approve refund / Revoke" --> K
  Q --> O
  K -- "tUSD8 back to the payer only" --> C
  K -- "settle after the hold window" --> M[Merchant payout + fee]
  W -- "reads events every 3 s (HTTPS)" --> K
```

## Core flows

1. **Pay.** The customer signs an EIP-3009 `ReceiveWithAuthorization` bound to their wallet and the order. The relayer submits `payWithAuthorization` and pays the gas (or the customer uses approve + `pay`). The order is created and the hold window starts.
2. **Refund.** The customer requests a refund on the receipt (signing a free message with the paying wallet). The assistant applies the written policy (`web/src/lib/refund-policy.ts`), optionally asks Claude for a *veto only*, runs `previewRefund`, and only then sends `refund` from the agent key.
3. **Escalate.** If the refund is above the agent's per-refund cap (or its budget is used up), the customer sees an amber **"Sent to the shop owner for review"**. The owner sees it in the **Review queue** on `/merchant` and presses **Approve refund** (sent from the owner's own wallet, no relayer, no agent key) or **Decline**.
4. **Settle.** After the hold window anyone can call `settle` (the app has a **Release funds** button). The shop is paid, minus the fee.
5. **Revoke.** The owner presses **Revoke** on the dashboard: the agent stops at once.

A step-by-step walk-through is in [docs/DEMO_SCRIPT.md](docs/DEMO_SCRIPT.md).

## How it uses Aevum

| | |
|---|---|
| Network | QDay Aevum testnet, chain **44005** (Shanghai EVM, legacy transactions, HTTPS RPC, no WebSocket) |
| Contract | `0x33648b39DB3Ed349d05337aeFFD40866DDD0f80D` (deploy block 5343581) |
| Token | tUSD8 `0x456569838f1d43009A91ebA4263147Afd7233483`, 6 decimals, **EIP-2612 / EIP-3009**. Gasless pay uses `receiveWithAuthorization`, so only our contract can pull the funds; the nonce is bound to the contract, the payer and the order |
| Logs | every scan uses `getLogsChunked` (the RPC allows 1,000 blocks per call); the receipt polls every 3 seconds |
| Evidence | [docs/DEPLOYMENTS.md](docs/DEPLOYMENTS.md): deploy tx, settings, and a full first order (gasless pay, partial refund, settle) with every tx hash. [docs/EVIDENCE.md](docs/EVIDENCE.md): attacks sent on-chain and the revert reason of each (generated by `script/evidence/attacks.sh`) |
| Not used | The ERC-8004 registry is not available for this challenge; the agent identity lives in our own contract |

Contract source: [contracts/src/Reversa.sol](contracts/src/Reversa.sol). Full behaviour: [SPEC.md](SPEC.md). Audit: [docs/AUDIT.md](docs/AUDIT.md).

## Judge quick test (no funds)

Run `make install && make dev`, then open http://localhost:3000. No wallet is needed for any of this:

1. **`/attack-lab`**: the refund function signature from the ABI (no address parameter), the agent's live limits, and live `previewRefund` checks against real orders: a stranger, a refund above the cap, above what was paid, after the window, after settlement, and on an already refunded order. Each is shown as a card with the contract's code and a green **Blocked** badge. It also decodes the real refund transaction live to show the money went to the payer.
2. **`/merchant`**: read-only view. KPIs, the orders table and the agent panel (limits, remaining budget, gauge) are rebuilt from on-chain events. Controls only appear for the owner wallet.
3. **A receipt**, for example from the orders table: a live timeline read from the chain every 3 seconds.

With a wallet and a little test tUSD8 you can also buy something and request a refund (see the demo script).

## Setup

Needs Node 22+, pnpm and Foundry. `make help` lists everything.

```sh
git clone --recursive https://github.com/harshadkumarsasi/reversa.git && cd reversa
make install     # Solidity libs and JS packages
make check       # build, Shanghai opcode check, contract tests, fork tests, web tests, typecheck
make dev         # the web app on http://localhost:3000
```

Copy `web/.env.example` to `web/.env.local` and fill it in. Never commit the filled-in file.

| Variable | Public? | What it is |
|---|---|---|
| `NEXT_PUBLIC_NETWORKS` | yes | Networks offered. Keep `aevum` |
| `NEXT_PUBLIC_REVERSA_AEVUM` | yes | The Reversa contract address on Aevum |
| `NEXT_PUBLIC_DEPLOY_BLOCK_AEVUM` | yes | Block the contract was deployed in (event scans start here) |
| `RELAYER_PRIVATE_KEY` | **secret** | Pays gas for gasless payments and "Release funds". A fresh key with a little tQDAY |
| `AGENT_PRIVATE_KEY` | **secret** | The refund agent's key. Its address must be the on-chain agent. Needs a little tQDAY |
| `ANTHROPIC_API_KEY` | **secret**, optional | If set, Claude can *veto* refunds. If empty, the rules engine decides alone |
| `ANTHROPIC_MODEL` | optional | Claude model for the veto. Default `claude-opus-5-5` |
| `KV_REST_API_URL` + `KV_REST_API_TOKEN` (or `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN`) | **secret** | Upstash Redis for shared server state. Vercel adds these when you connect Upstash. Without them the app uses memory (local development only) |
| `RELAYER_DAILY_TX_LIMIT`, `AGENT_DAILY_TX_LIMIT` | optional | Daily caps on relayer and agent transactions (defaults 100 and 50) |
| `TRUSTED_IP_HEADER` | optional | The header your host sets for the real client IP (Vercel: `x-vercel-forwarded-for`) |

Local development uses `make fork` (chain 440050, a local copy of Aevum). Anvil's public keys are for the local fork only and must never be used on Aevum.
Deploying the site: [docs/DEPLOY.md](docs/DEPLOY.md). Relayer notes: [docs/RELAYER.md](docs/RELAYER.md).

## Limitations and threat model

Read [SPEC.md section 12](SPEC.md#12-audit-outcome-and-threat-model) and [docs/AUDIT.md](docs/AUDIT.md) (an adversarial audit: no Critical or High findings, 23 findings each marked Fixed / Accepted / Documented). The honest summary:

- **A stolen agent key costs at most `totalBudget`.** It can only refund to customers who paid, but a thief can also *be* a customer (pay, get the goods, refund themselves while the window is open). Ship high-value goods only after `settle`.
- **The agent budget window is fixed 24 hours**, so up to 2 x `dailyBudget` can go out across a window boundary. The per-refund cap and the lifetime budget still bound it.
- **`setAgent` refills the lifetime budget.** Never automate it.
- **The contract does not know prices.** The app checks the amount against its server-side price list before sponsoring a payment.
- **tUSD8 is upgradeable and can blacklist addresses.** A blacklisted payer cannot be refunded on-chain; a blacklisted payout address blocks `settle` until the owner changes it.
- **The owner is immutable** (set at deploy). The owner key is the most valuable key in the system; use a hardware wallet. Roadmap: multisig and two-step transfer.
- **Server state needs Redis on Vercel.** Rate limits, daily caps, idempotency, the refund decision log, the review queue and the "one answer per order" guard live in Upstash Redis (30-day decisions, 24-hour idempotency, atomic guards, namespaced by chain and contract). If the storage is down, anything that moves money fails closed (503, nothing sent). Without Redis configured the app falls back to memory and warns, which is fine locally but not shared between serverless instances. See `docs/DEPLOY.md`, step 3.
- **Claude is a veto, never an approver.** It sees the customer's note as untrusted text, has two tools that take no address and no amount, and can only turn a "yes" into a "no".
- Testnet only. Test tokens have no value.

## Roadmap

From SPEC section 8 (deliberately not in v1): multi-merchant, merchant-signed price quotes, token allowlists, upgradeability, account abstraction, ERC-8004 identity. Also: a multisig owner with two-step ownership transfer, a shared store (Redis/DB) for relayer limits and the decision log, an indexer for large order histories, and sliding-window agent budgets.

## Credit and license

Reversa is based on the **[Aevum Starter Kit](https://github.com/qday-io/aevum-starter-kit)** by **PQA Labs** (MIT). The kit's `Checkout.sol`, chain config, EIP-3009 helpers and web scaffolding are the starting point;
the original [LICENSE](LICENSE) (MIT, Copyright (c) 2026 PQA Labs) is kept. Third-party libraries are listed in [NOTICE.md](NOTICE.md).
