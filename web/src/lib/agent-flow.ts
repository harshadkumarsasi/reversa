import type { Address, Hex } from "viem";
import { describeRefundCode } from "./errors";
import { money } from "./format";
import type { JudgeFacts, JudgeVerdict } from "./llm-judge";
import { decidePolicy, type PolicyOrder } from "./refund-policy";
import { REQUEST_REASONS } from "./refund-request";

/**
 * One refund request, start to finish. Everything that touches the outside world is passed in (`FlowDeps`),
 * so the order of the safety steps can be tested without a network:
 *
 *   1. The signer must be the payer on chain (the request is not from a stranger).
 *   2. The written rules decide (refund-policy.ts). If they say no, that is final.
 *   3. If Claude is configured, it may veto. It can never turn a "no" into a "yes".
 *   4. previewRefund (a free dry run of the contract's own checks) must return 0.
 *   5. Only then is Reversa.refund(orderKey, amount, reason) sent from the agent key.
 *
 * Who gets paid is never decided here. `refund` has no recipient: the contract pays the order's payer.
 * The customer's note is passed ONLY to the optional Claude call, as untrusted text. No code path below
 * reads it to choose an address or an amount.
 */

export interface ChainOrder extends PolicyOrder {
  payer: Address;
}

export interface FlowDeps {
  readOrder(orderKey: Hex): Promise<ChainOrder>;
  chainNow(): Promise<number>;
  perRefundMax(): Promise<bigint>;
  /** The address the contract treats as the agent. */
  agentAddress(): Promise<Address>;
  /** Reversa.previewRefund(agent, orderKey, amount). 0 means the refund would go through. */
  preview(agent: Address, orderKey: Hex, amount: bigint): Promise<number>;
  /** Reversa.refund(orderKey, amount, reason) from the agent key. Returns the tx hash. */
  send(orderKey: Hex, amount: bigint, reason: number): Promise<Hex>;
  /** Optional veto from Claude. Absent when ANTHROPIC_API_KEY is not set. */
  judge?: (facts: JudgeFacts) => Promise<JudgeVerdict | null>;
  /** Plain-language text for a send error. */
  explainError: (e: unknown) => string;
  symbol?: string;
}

export interface FlowInput {
  orderKey: Hex;
  /** The address that signed the request. Already verified by the caller. */
  signer: Address;
  reason: number;
  /** Sanitised customer text. Untrusted. Only ever shown to Claude and kept in the audit log. */
  note: string;
}

export interface Outcome {
  decision: "approved" | "denied" | "blocked";
  message: string;
  engine: "rules" | "claude" | "contract";
  amount?: bigint;
  hash?: Hex;
  /** previewRefund code when the contract's own check refused it. */
  code?: number;
  escalate?: boolean;
  /** Technical detail for the audit log only. Never sent to the customer. */
  detail?: string;
}

export async function processRefundRequest(input: FlowInput, deps: FlowDeps): Promise<Outcome> {
  const sym = deps.symbol ?? "tUSD8";
  const order = await deps.readOrder(input.orderKey);

  // 1. Only the payer may ask.
  if (order.payer.toLowerCase() !== input.signer.toLowerCase()) {
    return { decision: "denied", engine: "rules", message: "Please sign with the wallet that paid for this order." };
  }

  // 2. The written rules.
  const [now, perRefundMax] = await Promise.all([deps.chainNow(), deps.perRefundMax()]);
  const rule = decidePolicy({ reason: input.reason, order, now, perRefundMax, symbol: sym });
  if (rule.action === "deny") return { decision: "denied", engine: "rules", message: rule.message, escalate: rule.escalate };

  // 3. Optional veto from Claude (only asked about requests the rules already approved).
  let engine: Outcome["engine"] = "rules";
  let message = rule.message;
  if (deps.judge) {
    const reasonLabel = REQUEST_REASONS.find((r) => r.code === input.reason)?.label ?? "Other";
    const verdict = await deps.judge({
      reasonLabel,
      amountText: `${money(rule.amount)} ${sym}`,
      orderAmountText: `${money(order.amount)} ${sym}`,
      perRefundMaxText: `${money(perRefundMax)} ${sym}`,
      minutesLeft: Math.max(0, Math.floor((Number(order.releaseAt) - now) / 60)),
      note: input.note,
    });
    if (verdict) {
      engine = "claude";
      if (verdict.action === "deny") return { decision: "denied", engine, message: verdict.justification, escalate: true };
      message = verdict.justification;
    }
  }

  // 4. The contract's own dry run. If it says no, nothing is sent.
  const agent = await deps.agentAddress();
  const code = await deps.preview(agent, input.orderKey, rule.amount);
  if (code !== 0) {
    const info = describeRefundCode(code);
    return { decision: "blocked", engine: "contract", code, message: `We couldn't send this refund automatically. ${info.message} The shop owner will review it.`, escalate: true, detail: `previewRefund returned ${code} (${info.name})` };
  }

  // 5. Send. Arguments are exactly (orderKey, amount, reason). There is no recipient to choose.
  try {
    const hash = await deps.send(input.orderKey, rule.amount, input.reason);
    return { decision: "approved", engine, message, amount: rule.amount, hash };
  } catch (e) {
    return { decision: "blocked", engine: "contract", message: "We couldn't send this refund just now. Please try again in a moment, or contact the shop.", escalate: true, detail: deps.explainError(e) };
  }
}
