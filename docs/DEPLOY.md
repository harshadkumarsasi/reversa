# Deploying the web app to Vercel

Step by step, for the Reversa demo on **Aevum testnet only**. Nothing here has been deployed for you.
Read `docs/RELAYER.md` too. Step 3 (Upstash Redis) is what makes the server-side state survive on Vercel.

## 1. Before you start

- The contract is already live: `0x33648b39DB3Ed349d05337aeFFD40866DDD0f80D`, deploy block `5343581` (`docs/DEPLOYMENTS.md`).
- You need three funded wallets, **all different from each other and from the owner**:

  | Wallet | Used for | Needs |
  |---|---|---|
  | Relayer (`RELAYER_PRIVATE_KEY`) | pays gas for gasless payments and for "Release funds" | a little tQDAY (1 tQDAY is plenty) |
  | Agent (`AGENT_PRIVATE_KEY`) | sends the refunds the assistant approves | a little tQDAY for gas. Its **address must equal the on-chain agent** `0xd0B6F74D8D9d0FB1C055C899B4c60404E7cE1451`, so it is the same key you used in `setAgent` |
  | Owner | the merchant wallet in your browser (dashboard, Revoke) | already set. **Never put the owner key on the server** |

- Never paste a private key into chat, a commit, a screenshot or a build log. Enter it only in the Vercel dashboard.
- Never use one of anvil's public keys: the app refuses them on Aevum.

## 2. Create the project

1. Push this repo to GitHub (it is already at `harshadkumarsasi/reversa`).
2. In Vercel: **Add New → Project → Import** the repo.
3. Project settings on the import screen:
   - **Framework Preset:** Next.js
   - **Root Directory:** `web`
   - **Include source files outside of the Root Directory in the Build Step:** **ON** (the app imports the workspace package `packages/aevum`)
   - **Install Command:** leave the default (Vercel detects pnpm from `pnpm-lock.yaml`)
   - **Build Command:** `next build` (default)
   - **Node.js version:** 22.x or newer (Settings → General)
4. Do not click Deploy yet. Add the environment variables first (next section).

## 3. Add Upstash Redis (shared state)

The server must remember a few things between requests: rate limits, the daily caps, "this payment or release was already sent",
and the refund decision log, the review queue and each order's decision. Vercel runs many short-lived instances, so this has to live
in a shared database. Upstash Redis (free tier is enough) does it.

1. In the Vercel project: **Storage → Create Database → Upstash (Redis)** (from the Marketplace), pick the region closest to your functions,
   and **connect it to this project** for Production. Vercel then adds the variables `KV_REST_API_URL` and `KV_REST_API_TOKEN` for you.
   (Doing it by hand instead: create a Redis database at upstash.com and add `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`
   from its REST API section. The app accepts either pair.)
2. Do not copy these values anywhere else. They are secret (see the table below).
3. Redeploy so the new variables are picked up.

What is stored, and for how long (keys start with `reversa:<chain id>:<contract address>:`, so a redeploy of the contract starts clean):

| What | Kept |
|---|---|
| Decision log and each order's decision (which is also the review queue) | 30 days, the log capped at 200 entries |
| "Payment or release already sent" idempotency keys | 24 hours |
| Rate-limit counters (keyed by a hash, never a raw IP), daily caps | about a minute, and two days |
| "This refund is being decided right now" marker | 2 minutes |

No private keys, signatures or raw IP addresses are stored; a customer's note is cut to 120 characters.

**If the storage is down:** anything that moves money fails closed. `/api/relay`, `/api/settle` and `/api/agent` answer 503 ("temporarily
unavailable, nothing was sent") and send nothing; the dashboard and the receipt, which only read, keep working and say the log is unavailable.

**If you forget this step:** the site still works, with one warning in the runtime logs (`[store] No Redis configured`), but every
instance then keeps its own state, so limits are weaker and the decision log can be empty after a cold start. `GET /api/agent` tells you
which storage is active.

## 4. Environment variables

Add them under **Settings → Environment Variables**, for **Production** (and Preview if you want previews to work; previews then also spend gas, so prefer Production only).

| Name | Value | Secret? |
|---|---|---|
| `NEXT_PUBLIC_NETWORKS` | `aevum` | No (public) |
| `NEXT_PUBLIC_REVERSA_AEVUM` | `0x33648b39DB3Ed349d05337aeFFD40866DDD0f80D` | No (public) |
| `NEXT_PUBLIC_DEPLOY_BLOCK_AEVUM` | `5343581` | No (public) |
| `RELAYER_PRIVATE_KEY` | the relayer wallet's key | **Yes. Mark as Sensitive.** |
| `AGENT_PRIVATE_KEY` | the agent wallet's key | **Yes. Mark as Sensitive.** |
| `KV_REST_API_URL` and `KV_REST_API_TOKEN` | added for you when you connect Upstash Redis in step 3 (or use `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`) | **Yes. Both are secret.** |
| `ANTHROPIC_API_KEY` | optional. If set, Claude acts as a veto on refunds; if empty, the rules engine decides alone | **Yes. Mark as Sensitive.** |
| `ANTHROPIC_MODEL` | optional, default `claude-opus-5-5` | No |
| `RELAYER_DAILY_TX_LIMIT` | optional, default 100 (payments + releases per day) | No |
| `AGENT_DAILY_TX_LIMIT` | optional, default 50 (refund transactions per day) | No |
| `TRUSTED_IP_HEADER` | `x-vercel-forwarded-for` (so rate limits use the real client IP and not a header a caller can forge) | No |
| `NEXT_PUBLIC_WC_PROJECT_ID` | optional, only if you want WalletConnect (QR for mobile wallets). Without it, browser-extension wallets work | No (public) |

Rules of thumb:

- Anything starting with `NEXT_PUBLIC_` is **sent to every visitor's browser**. Only put public values there.
- The three keys are read on the server only (`process.env`) and are never returned or logged by the app.
- Keep `NEXT_PUBLIC_NETWORKS=aevum`. Do not add `fork` or `local`: they would point wallets at `127.0.0.1`.
- `.env.local` files are git-ignored and are not used by Vercel. Do not upload them.

## 5. Deploy

Click **Deploy**. If the build fails, open the build log: the usual causes are a missing "include files outside root" setting or Node older than 22.

## 6. What is enforced on chain whatever the storage does

- A customer cannot be charged twice for the same order, and an order cannot be settled twice.
- Only the exact price is sponsored, only our own functions are called, and every transaction is simulated first.
- A refund can only go to the payer, never above what was paid, and never beyond the agent's per-refund, daily and lifetime budgets (0.2 / 0.5 / 1.0 tUSD8). **The worst case of a stolen agent key is the lifetime budget.**
- Keep only a small amount of tQDAY in the relayer and agent wallets, and top up by hand.

## 7. Check the live site

Replace `https://YOUR-SITE` with the Vercel URL.

**Basics**
- [ ] `https://YOUR-SITE/` shows the Reversa shop with 3 items (0.05, 0.10, 0.25 tUSD8). No "starter kit" wording.
- [ ] The browser tab shows the Reversa icon. Open the browser console: no red errors.
- [ ] On a phone (or a 375px wide window) there is no sideways scrolling.
- [ ] `https://YOUR-SITE/dev` loads (developer tools) and its page source contains `noindex`.

**API switches** (each should answer in a second or two)
- [ ] `curl https://YOUR-SITE/api/relay` returns `{"enabled":true}`. If `false`: `RELAYER_PRIVATE_KEY` is missing, malformed, or an anvil key.
- [ ] `curl https://YOUR-SITE/api/settle` returns `{"enabled":true}`.
- [ ] `curl https://YOUR-SITE/api/agent` returns `{"enabled":true,"claude":...,"store":"redis"}`. `claude` is `true` only if `ANTHROPIC_API_KEY` is set. **`store` must say `redis`.** If it says `memory`, the Upstash variables are missing: go back to step 3.
- [ ] `curl -i https://YOUR-SITE/api/agent/audit` returns `401` (the log is owner only).

**Secrets are not exposed**
- [ ] View the page source and search the downloaded JavaScript for `PRIVATE_KEY` and for your key's first characters. Neither appears.
- [ ] Open the Vercel deployment's **Runtime Logs** after a purchase and a refund request: no key, no signature and no full request body is logged.

**A full lifecycle with a customer wallet** (a wallet that is not the owner, holding at least 0.10 tUSD8)
- [ ] Pay 0.10 on the Enamel pin page with **Gasless**. Toasts show the steps and the receipt opens.
- [ ] The receipt shows **Held safely** with a countdown. The Paid transaction link opens on the explorer.
- [ ] **Request a refund** (reason "Defective"): approved, the receipt becomes **Refunded**, and the refund transaction link works.
- [ ] Buy another item and let the 5 minute window pass. The receipt shows **Ready to release**; press **Release funds**; it becomes **Completed**.

**Merchant dashboard** (connect the owner wallet `0xc72C…1301`)
- [ ] `/merchant` shows "Owner wallet connected", the KPIs match the orders table, and the orders match the explorer.
- [ ] The refund assistant panel shows Active, the 10-day expiry, the 0.2 / 0.5 / 1.0 limits and the gauge.
- [ ] **Load decision log** asks for one free signature and lists the decisions. They are kept 30 days: after a redeploy or a few minutes of idle, the same entries are still there.
- [ ] **Export CSV** downloads a file with one row per order.
- [ ] Do **not** press Revoke unless you mean it. It is real and immediate.
- [ ] Connect any other wallet: the page is read-only, with no Revoke, Release or decision-log buttons.

**Money and limits**
- [ ] Relayer and agent wallets still have tQDAY after the test (check the explorer). Top up if low.
- [ ] After the test, the agent's `totalSpent` on the explorer or the dashboard equals what was refunded by the assistant.

## 8. If something goes wrong

- **Roll back:** Vercel → Deployments → pick the previous good one → **Promote to Production**.
- **Suspected key leak:** rotate the relayer key at once (new wallet, new Vercel value, redeploy). For the agent key, press **Revoke** on the dashboard first, then set up a new agent by hand with `setAgent` (which resets its budgets), then update `AGENT_PRIVATE_KEY`.
- **Gasless stopped working:** the relayer is probably out of tQDAY, or it hit its daily cap. Customers can still use the Standard method.
