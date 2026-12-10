# Gasless relayer: what it does and where its limits live

`web/src/app/api/relay/route.ts` submits `Reversa.payWithAuthorization` for customers who signed an EIP-3009
`ReceiveWithAuthorization`. It pays the gas from `RELAYER_PRIVATE_KEY`. Its rules are in
`web/src/lib/relay-guard.ts` (and tested in `web/src/lib/relay-guard.test.ts`).

## What it checks, in order

1. Per-IP rate limit (10 per minute). The IP comes from `TRUSTED_IP_HEADER` if set, otherwise from the last
   `X-Forwarded-For` entry. Never from the first entry, which clients can forge.
2. The request is well formed, is for chain 44005, and names an item from the server's price list.
3. `amount` equals that item's price exactly. The browser's idea of the price is never used.
4. The signature window: it has already started, has at least 30 seconds left, and ends within 10 minutes.
5. Per-payer rate limit (3 per minute).
6. Idempotency. The order key (`keccak256(payer, orderId)`, the same key the contract uses) was seen before, or already exists on
   chain: return the first result, never send a second transaction.
7. Daily cap on transactions sent (`RELAYER_DAILY_TX_LIMIT`, default 100).
8. Simulation (`eth_call`). A bad, expired or replayed signature fails here and costs no gas.
9. A legacy (type 0) transaction to our own contract's `payWithAuthorization`. Nothing else is ever sent.

The relayer is switched off if its key is one of anvil's public keys and the network is not a local one.

## Where the limits are kept

The rate limits (1, 5), the daily cap (7) and the "already submitted" memory (6) are kept in the **shared store**
(`web/src/lib/store.ts`): Upstash Redis when it is configured (Vercel), in this process's memory otherwise (local development and tests).
Every guard is atomic (Redis `SET NX` and `INCR`), so two parallel requests cannot both get through, and the cap is reserved
**before** a transaction is sent. Keys are namespaced by chain id and contract address, idempotency keys live 24 hours, and rate-limit
keys are hashes (no raw IP addresses are stored).

**If the storage is down, the relayer fails closed:** it answers 503 ("Nothing was sent") and sends nothing, instead of going ahead without its guards.

Without Redis (for example a local `next start`) the same code runs against memory, with one warning in the server log in production,
and then each instance has its own copy. Set up Upstash before deploying: `docs/DEPLOY.md` section 3.

What also holds on any host, because it is enforced on chain or before sending:

- A customer cannot be charged twice for the same order. The contract rejects a second payment for the same order key, and
  the relayer checks the chain before sending.
- Only the exact price is sponsored, only our own function is called, and every send is simulated first.
- Keep only a small amount of tQDAY in the relayer wallet.
