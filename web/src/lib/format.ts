import { formatUnits, keccak256, toHex, type Hex } from "viem";

/** Random bytes32 order id. One per purchase attempt; kept until the payment succeeds. */
export function newOrderId(): Hex {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return keccak256(toHex(bytes));
}

/**
 * THE short form of an order's identity, used on every page, in the decision log and in the review queue: the first 4 and
 * last 4 hex characters of the receipt ID (the orderKey), like #F96C-38E1. The full receipt ID is the page's URL, the
 * hover text (see components/ReceiptId.tsx) and the CSV. Never derive a label from the orderId: a customer sees one ID.
 */
export function receiptLabel(orderKey: string): string {
  return `#${orderKey.slice(2, 6).toUpperCase()}-${orderKey.slice(-4).toUpperCase()}`;
}

export function short(value: string, head = 6, tail = 4): string {
  return value.length > head + tail + 1 ? `${value.slice(0, head)}…${value.slice(-tail)}` : value;
}

/** 1_250_000n → "1.25". Keeps at least 2 decimals, drops trailing zeros beyond that. */
export function money(units: bigint, decimals = 6): string {
  const [whole, frac = ""] = formatUnits(units, decimals).split(".");
  const trimmed = frac.replace(/0+$/, "").padEnd(2, "0");
  return `${whole}.${trimmed}`;
}

/** 305 → "5:05". */
export function clock(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
