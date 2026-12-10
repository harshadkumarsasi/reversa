import { formatUnits, keccak256, toHex, type Hex } from "viem";

/** Random bytes32 order id. One per purchase attempt; kept until the payment succeeds. */
export function newOrderId(): Hex {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return keccak256(toHex(bytes));
}

/** Short, human-friendly label for a bytes32 id: #A1B2-C3D4. */
export function orderLabel(id: string): string {
  return `#${id.slice(2, 6).toUpperCase()}-${id.slice(-4).toUpperCase()}`;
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
