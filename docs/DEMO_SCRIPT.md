# Demo script

Two parts: a timed **3-minute pitch** (this section) and the detailed **flows** you walk through live (below).

## Before you start (5 minutes, not part of the 3)

- Two browser profiles (or two wallet accounts): **Customer** (holds at least 0.40 tUSD8, not the owner) and **Owner** (`0xc72C…1301`, has a little tQDAY).
- The site is open and the **relayer** and **agent** wallets have tQDAY (check `/api/relay` says `{"enabled":true}`).
- **Two minutes before you start talking**, as the customer, buy the **Canvas tote** (0.25 tUSD8). Its 5 minute hold window must still be open at 1:45. Keep that receipt in a tab.
- Open these tabs: shop `/`, `/merchant` (Owner profile), `/attack-lab`, `docs/DEPLOYMENTS.md` on GitHub, and an explorer tab on the first order's settle tx.
- Know the numbers: agent limits **0.2 per refund / 0.5 per day / 1.0 lifetime**, hold window **5 minutes**, fee **0.5%**.

## The 3-minute script

| Time | Beat | Say | Do |
|---|---|---|---|
| **0:00 to 0:15** (15 s) | **Problem** | "Refund automation is great until the key that can send refunds gets tricked or stolen. Today that key can drain the till." | Shop page on screen. Nothing to click. |
| **0:15 to 0:45** (30 s) | **Gasless buy** | "The customer pays in tUSD8 and signs once. No gas. The money does not go to the shop: it waits in a contract for a short hold window." | Click **Enamel pin** → **Pay 0.10 tUSD8** → sign. Toasts run. Click **View your receipt**: *Held safely*, countdown running. |
| **0:45 to 1:05** (20 s) | **Merchant dashboard** | "The merchant sees every number rebuilt from on-chain events. The refund assistant is limited by the contract, and the worst case if its key is stolen is this number." | Switch to `/merchant`: KPIs, orders table, **Refund assistant** panel (gauge, "Worst case…" line). |
| **1:05 to 1:45** (40 s) | **Refund request and agent decision** | "The customer asks for a refund and signs it with the wallet that paid. The agent applies the shop's written policy, asks the contract's dry run, then sends it. The refund can only go back to this wallet: the function has no recipient." | On the Enamel pin receipt: **Request a refund** → *Defective* → sign. Green **Refund approved**, receipt turns **Refunded**. Then the **Canvas tote** receipt: *Defective* → sign → amber **Sent to the shop owner for review**. "0.25 is above the agent's 0.20 limit, so it does not refuse: it escalates." |
| **1:45 to 2:05** (20 s) | **Owner review** | "The owner decides, from their own wallet. No agent key, no relayer." | Owner profile, `/merchant` → **Review queue** → **Load review queue** → **Approve refund** → confirm. Row becomes **Refunded**; the decision log shows Escalated then Approved. |
| **2:05 to 2:35** (30 s) | **Attack Lab** | "Now try to break it. These are live questions to the real contract, no wallet. A stranger: blocked. Above the limit: blocked. Above what was paid: blocked. After the window or after settlement: blocked." | `/attack-lab`: the `refund(...)` signature with no address, the green **Blocked** cards, then **Where refunds go** (the transfer went to the payer). |
| **2:35 to 2:50** (15 s) | **Evidence and limits** | "Every step is on Aevum with hashes. And we are honest about limits: a stolen agent key costs at most its lifetime budget, and if the shared storage is ever down, refunds and payments stop instead of running unguarded." | Show `DEPLOYMENTS.md` (first order lifecycle) and the **Recorded on-chain** table in the Attack Lab. Point at the README "Limitations" section. |
| **2:50 to 3:00** (10 s) | **Close** | "Reversa: an AI refund agent you can trust because the contract, not the agent, enforces the rules." | Back to the shop page. |

Total: 15 + 30 + 20 + 40 + 20 + 30 + 15 + 10 = **180 seconds**.

## Fallback plan if the testnet is slow

The hold window is 5 minutes and blocks take a couple of seconds, so a slow RPC hurts the live beats first. In order:

1. **Slow confirmation on the buy (0:15 to 0:45).** Do not wait on the spinner. Say the one-liner, then open the receipt of an order you bought earlier (any settled or refunded one from the orders table). The timeline is the same story.
2. **Gasless fails** (the relayer is out of gas or rate-limited). Switch to **Standard** (approve + pay) on the same page, or skip straight to a pre-bought order. Say "gasless needs our relayer funded; here is the same flow".
3. **The agent or the refund request is slow.** Use the receipt you prepared earlier that already shows the amber *Sent to the shop owner for review* state, and go on to the owner review.
4. **The owner approval is slow.** Narrate while it confirms ("a legacy transaction, one block"), or show the earlier approved row in the decision log. If the log is empty or unavailable, show the order row's **Refunded** status instead: that comes from the chain.
5. **The whole chain is unreachable.** The Attack Lab's *Recorded on-chain* table and `docs/DEPLOYMENTS.md` are static evidence with explorer links. Open `docs/EVIDENCE.md` and the first order's three hashes, and walk the story from them.
6. **Everything is down, or the venue has no wifi.** Run locally against a copy of the chain: `make fork` in one terminal, then `NEXT_PUBLIC_NETWORKS=fork` with the contract address in `NEXT_PUBLIC_REVERSA_FORK` and `make dev` (see `docs/DEPLOY.md` and the README). The Attack Lab works the same on the fork. Say it is a local copy of the testnet.
7. **Never improvise a claim.** If something cannot be shown live, say "this is recorded on-chain" and show the hash.

## Flows

### 1. Customer buys gasless
1. Open the shop, pick **Enamel pin** (0.10 tUSD8), connect the customer wallet, press **Pay**, sign. No gas needed.
2. The receipt opens: **Held safely** with a 5 minute countdown.

### 2. Customer requests a refund the assistant can approve
1. On the receipt, **Request a refund** → reason **Defective** → **Request refund** → sign the free message.
2. Green **Refund approved**. The receipt becomes **Refunded**, with the refund transaction link.

### 3. Customer requests a refund above the assistant's cap → escalation → owner approves
The assistant may send at most **0.20 tUSD8** per refund. The **Canvas tote** costs **0.25**, so it is above that.
1. As the customer, buy the **Canvas tote** (0.25).
2. On the receipt, **Request a refund** → **Defective** → **Request refund** → sign.
3. The result is an **amber** box: **Sent to the shop owner for review**. It is not an error and not a refusal. Reload the page: the amber status stays and the form does not come back.
4. Switch the wallet to the **owner** (`0xc72C…1301`) and open **/merchant**.
5. In **Review queue** press **Load review queue** (one free signature). The request is there: receipt ID, 0.25 tUSD8, reason, the customer's note as plain text.
6. Press **Approve refund**, confirm in the wallet. The refund is sent **from the owner's wallet** (no relayer, no agent key). A toast shows the transaction status.
7. The orders table row becomes **Refunded**, the queue empties, the decision log shows **Escalated** (amber) then **Approved** by the shop owner. The customer's receipt turns **Refunded**.
8. To show the other branch, press **Decline** instead: the customer's receipt shows a red "declined" status.

Say out loud: *the refund can only go to the wallet that paid. Approve, agent or owner, nobody can type another address: the contract's `refund` has no recipient argument.* The review queue and decision log are kept in shared storage (Upstash Redis, 30 days; `docs/DEPLOY.md` step 3); the refund itself is permanent on chain.

### 4. Release funds
After the 5 minute window, an unrefunded order shows **Ready to release**. Press **Release funds** (or **Release matured** on the dashboard). The shop is paid minus the 0.5% fee.
