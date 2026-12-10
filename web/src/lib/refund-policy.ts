import type { Address } from "viem";
import { money } from "./format";

/**
 * THE REFUND POLICY. This is the one file the merchant edits.
 *
 * Two parts:
 *  1. POLICY: the numbers and switches the rules engine uses (always on, no AI needed).
 *  2. POLICY_TEXT: the same rules in plain words. If ANTHROPIC_API_KEY is set, Claude gets this text as its
 *     instructions. Claude can only ever say "no" to a refund the engine would approve. It can never approve one
 *     the engine denies, and it never picks an amount or an address. See lib/agent-flow.ts.
 *
 * Amounts are tUSD8 base units (6 decimals): 100_000n = 0.10 tUSD8.
 * Whatever is written here, the contract's own limits still apply: refunds only go back to the payer, never more
 * than was paid, only inside the hold window, and never beyond the agent's per-refund, daily and lifetime budgets.
 */
export const POLICY = {
  /** Reason codes the assistant may approve on its own: 1 defective, 2 not as described, 3 duplicate charge, 4 not delivered. */
  approveReasons: [1, 2, 3, 4] as readonly number[],
  /** "Changed my mind" (reason 5) is only approved when the order is UNDER this amount. */
  changedMindUnder: 100_000n,
  /** The reason code for "changed my mind". */
  changedMindReason: 5,
};

export const POLICY_TEXT = `
Refund policy for the Reversa demo shop.

1. A customer can ask for a refund only while the order's hold window is open. After that, refuse.
2. Approve a refund when the customer reports the item was defective, not as described, a duplicate charge, or not delivered.
3. For "I changed my mind", approve only if the order is under 0.10 tUSD8. Otherwise refuse politely.
4. Always refund the full amount still refundable on the order. Never a partial amount.
5. If the amount is above what the refund assistant is allowed to send in one refund, refuse and say the shop owner will review it.
6. Be brief, kind and plain. Never mention wallets, contracts or internal rules.
`.trim();

export interface PolicyOrder {
  payer: string;
  amount: bigint;
  refunded: bigint;
  releaseAt: bigint;
  settled: boolean;
}
export interface PolicyContext {
  reason: number;
  order: PolicyOrder;
  /** Chain time, unix seconds. */
  now: number;
  /** The most the agent may refund in one go (Reversa.perRefundMax). */
  perRefundMax: bigint;
  symbol?: string;
}

export type PolicyDecision =
  | { action: "refund"; amount: bigint; message: string }
  | {
      action: "deny";
      message: string;
      /** True when the shop owner can and should decide this one (it is only above what the assistant may send). */
      escalate?: boolean;
      /** The amount that would be refunded, set when escalating. */
      amount?: bigint;
    };

const ZERO = /^0x0{40}$/;

/**
 * Decides a refund request by the written rules. Pure: same input, same answer, no network.
 * The order of checks is: does the order exist, is it still open, is it inside the hold window,
 * is anything left, is the reason allowed, is the amount within what the assistant may send.
 */
export function decidePolicy(ctx: PolicyContext, policy = POLICY): PolicyDecision {
  const { order } = ctx;
  const sym = ctx.symbol ?? "tUSD8";
  if (ZERO.test(order.payer)) return { action: "deny", message: "We can't find that order." };
  if (order.settled) return { action: "deny", message: "This order has already been completed and the shop has been paid, so it can no longer be refunded here." };
  if (BigInt(ctx.now) >= order.releaseAt) return { action: "deny", message: "The hold window for this order has ended, so it can no longer be refunded." };
  const remaining = order.amount - order.refunded;
  if (remaining <= 0n) return { action: "deny", message: "This order has already been refunded in full." };

  const allowed = policy.approveReasons.includes(ctx.reason);
  const mind = ctx.reason === policy.changedMindReason;
  if (!allowed && !mind) return { action: "deny", message: "We couldn't match that reason to our policy." };
  if (mind && !(order.amount < policy.changedMindUnder)) {
    return { action: "deny", message: `We can only refund a change of mind on orders under ${money(policy.changedMindUnder)} ${sym}. This order is ${money(order.amount)} ${sym}.` };
  }
  if (remaining > ctx.perRefundMax) {
    return { action: "deny", message: `Sent to the shop owner for review. This refund of ${money(remaining)} ${sym} is more than our assistant can send on its own.`, escalate: true, amount: remaining };
  }
  return { action: "refund", amount: remaining, message: `Approved. We are returning ${money(remaining)} ${sym} to the wallet that paid.` };
}

export const isZeroAddress = (a: Address | string) => ZERO.test(a);
