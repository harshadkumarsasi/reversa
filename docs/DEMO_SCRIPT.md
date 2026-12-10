# Demo script

(The timed 3-minute version is added below in the 3C part. This section covers the refund flows you walk through live.)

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

Say out loud: *the refund can only go to the wallet that paid. Approve, agent or owner, nobody can type another address: the contract's `refund` has no recipient argument.* The in-memory note: the review queue and decision log live in the server's memory (see `docs/DEPLOY.md` section 5); the refund itself is permanent on chain.

### 4. Release funds
After the 5 minute window, an unrefunded order shows **Ready to release**. Press **Release funds** (or **Release matured** on the dashboard). The shop is paid minus the 0.5% fee.
