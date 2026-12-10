import type { Address, Hex } from "viem";
import { clock, money, short } from "./format";
import type { OrderStatus } from "./reversa-abi";

/** Reason codes from Reversa.refund (informational only on chain). */
export const REFUND_REASONS = ["Other reason", "Item was defective", "Not as described", "Duplicate charge", "Not delivered", "Changed their mind"] as const;
export function refundReason(code: number): string {
  return REFUND_REASONS[code] ?? "Other reason";
}

export interface ReceiptOrder {
  payer: Address;
  amount: bigint;
  refunded: bigint;
  paidAt: bigint;
  releaseAt: bigint;
  settled: boolean;
}
export interface PaidEvent {
  hash: Hex;
  block: bigint;
}
export interface RefundEvent {
  hash: Hex;
  block: bigint;
  amount: bigint;
  reason: number;
  by: Address;
  at?: number;
}
export interface SettledEvent {
  hash: Hex;
  block: bigint;
  toMerchant: bigint;
  fee: bigint;
  at?: number;
}

export interface ReceiptInput {
  order: ReceiptOrder;
  status: OrderStatus;
  /** Best estimate of the chain's current time, in unix seconds. */
  now: number;
  owner?: Address;
  symbol: string;
  decimals: number;
  paid?: PaidEvent;
  refunds: RefundEvent[];
  settled?: SettledEvent;
}

export type Tone = "good" | "warn" | "info" | "neutral";
export interface TimelineItem {
  id: string;
  title: string;
  detail: string;
  state: "done" | "active" | "pending";
  tone?: "refund";
  hash?: Hex;
}
export interface ReceiptView {
  tone: Tone;
  /** Short label for the status pill. */
  label: string;
  /** One plain sentence about where the money is right now. */
  explanation: string;
  items: TimelineItem[];
  /** True when nothing more can change, so polling can stop. */
  terminal: boolean;
  /** Seconds left in the hold window (0 when it is over). */
  remaining: number;
}

const when = (unix?: number | bigint) => (unix === undefined ? "" : new Date(Number(unix) * 1000).toLocaleString());

/**
 * Turns on-chain data into what the customer sees: a status in plain words and a timeline.
 * Pure function: same input, same output, which is what makes it testable.
 */
export function deriveReceipt(i: ReceiptInput): ReceiptView {
  const { order, status } = i;
  const m = (v: bigint) => `${money(v, i.decimals)} ${i.symbol}`;
  const remaining = Math.max(0, Number(order.releaseAt) - i.now);
  const windowOpen = remaining > 0;
  const terminal = status === "Settled" || status === "Refunded";
  const items: TimelineItem[] = [];

  items.push({ id: "paid", title: "Paid", detail: `${m(order.amount)} received and held. ${when(order.paidAt)}`, state: "done", hash: i.paid?.hash });

  const refundedEarly = status === "Refunded";
  const settled = status === "Settled";
  const holdState = windowOpen && !refundedEarly && !settled ? "active" : "done";
  items.push({
    id: "hold",
    title: "Hold window",
    detail:
      holdState === "active"
        ? `Refundable for ${clock(remaining)} more. After that the shop can be paid.`
        : refundedEarly
          ? "Ended early because the payment was refunded."
          : "The hold window is over.",
    state: holdState,
  });

  i.refunds.forEach((r, idx) => {
    const who = i.owner && r.by.toLowerCase() === i.owner.toLowerCase() ? "the shop" : "the shop's refund assistant";
    items.push({
      id: `refund-${idx}`,
      title: refundedEarly && idx === i.refunds.length - 1 ? "Refunded in full" : "Refund sent",
      detail: `${m(r.amount)} returned to your wallet by ${who}. ${refundReason(r.reason)}.${r.at ? ` ${when(r.at)}` : ""}`,
      state: "done",
      tone: "refund",
      hash: r.hash,
    });
  });
  // The chain says something was refunded but we haven't read the log yet: show it anyway.
  if (i.refunds.length === 0 && order.refunded > 0n) {
    items.push({ id: "refund-pending", title: refundedEarly ? "Refunded in full" : "Refund sent", detail: `${m(order.refunded)} returned to your wallet.`, state: "done", tone: "refund" });
  }

  if (settled) {
    const s = i.settled;
    items.push({
      id: "settled",
      title: "Settled",
      detail: s ? `${m(s.toMerchant)} paid to the shop${s.fee > 0n ? `, ${m(s.fee)} as a service fee` : ""}.${s.at ? ` ${when(s.at)}` : ""}` : "The shop has been paid.",
      state: "done",
      hash: s?.hash,
    });
  } else if (!refundedEarly) {
    items.push({
      id: "settle",
      title: "Release to the shop",
      detail: windowOpen ? "Happens after the hold window, unless you are refunded first." : "The window is over. Anyone can release the payment to the shop now.",
      state: windowOpen ? "pending" : "active",
    });
  }

  const net = order.amount - order.refunded;
  let tone: Tone;
  let label: string;
  let explanation: string;
  switch (status) {
    case "Settled":
      tone = "neutral"; // finished and quiet: green means "held and safe", blue means "refunded", grey means "done"
      label = "Completed";
      explanation = order.refunded > 0n ? `The shop has been paid ${m(i.settled?.toMerchant ?? net)} after a partial refund of ${m(order.refunded)}.` : "The hold window ended and the shop has been paid. This order is complete.";
      break;
    case "Refunded":
      tone = "info";
      label = "Refunded";
      explanation = `All ${m(order.amount)} was returned to the wallet that paid. The shop received nothing.`;
      break;
    case "PartiallyRefunded":
      tone = windowOpen ? "info" : "warn";
      label = "Partly refunded";
      explanation = `${m(order.refunded)} was returned to you. ${m(net)} is still held${windowOpen ? ` until the window ends in ${clock(remaining)}` : " and is waiting to be released to the shop"}.`;
      break;
    case "Held":
      tone = windowOpen ? "good" : "warn";
      label = windowOpen ? "Held safely" : "Ready to release";
      explanation = windowOpen
        ? `Your ${m(order.amount)} is held in the contract. It can only go back to you, or to the shop after ${clock(remaining)}.`
        : "The hold window has ended. The payment is waiting to be released to the shop.";
      break;
    default:
      tone = "neutral";
      label = "Not found";
      explanation = "We could not find this payment on the network.";
  }

  return { tone, label, explanation, items, terminal, remaining };
}

/** "0x12ab…ef90" for the page subtitle when we don't know the order id. */
export const shortKey = (key: string) => short(key, 8, 6);
