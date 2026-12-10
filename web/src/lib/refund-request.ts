import { isHex, keccak256, toBytes, type Hex } from "viem";
import { isBytes32 } from "./reversa";

/** Everything the refund-request form and /api/agent agree on. Safe to import in the browser. */

/** The reasons a customer can pick. The code is what Reversa.refund records on chain (0 = other is not offered). */
export const REQUEST_REASONS = [
  { code: 1, label: "Item was defective" },
  { code: 2, label: "Not as described" },
  { code: 3, label: "Duplicate charge" },
  { code: 4, label: "Not delivered" },
  { code: 5, label: "I changed my mind" },
] as const;

export const NOTE_MAX = 300;
export const REQUEST_MAX_AGE_SECONDS = 300;

/** Free text from a customer: untrusted. Keeps printable text only, trims it, and cuts it to NOTE_MAX characters. */
export function sanitizeNote(raw: unknown, max = NOTE_MAX): string {
  if (typeof raw !== "string") return "";
  // Collapse every kind of whitespace first, then drop invisible and control characters (including direction overrides).
  return raw.replace(/\s+/g, " ").replace(/[\p{Cc}\p{Cf}]/gu, "").replace(/\s+/g, " ").trim().slice(0, max);
}

/**
 * The text the customer signs to ask for a refund. It names the order, the reason and a hash of the note, so
 * nobody else can make a request for them, change the reason, or swap the note.
 */
export function refundRequestMessage(p: { orderKey: Hex; reason: number; note: string; ts: number }): string {
  return ["Reversa refund request", `Order: ${p.orderKey.toLowerCase()}`, `Reason: ${p.reason}`, `Note hash: ${keccak256(toBytes(p.note))}`, `Time: ${p.ts}`].join("\n");
}

/** The text the owner signs to read the decision log. */
export function auditReadMessage(ts: number): string {
  return `Reversa decision log\nTime: ${ts}`;
}

/** The text the owner signs to decline an escalated request. (Approving needs no signature: the refund transaction itself proves it.) */
export function reviewMessage(p: { orderKey: Hex; action: "decline"; ts: number }): string {
  return ["Reversa review", `Order: ${p.orderKey.toLowerCase()}`, `Action: ${p.action}`, `Time: ${p.ts}`].join("\n");
}

export interface RefundRequest {
  orderKey: Hex;
  reason: number;
  note: string;
  ts: number;
  signature: Hex;
}

export function parseRefundRequest(body: unknown, nowSec: number): { ok: true; request: RefundRequest } | { ok: false; error: string } {
  if (!body || typeof body !== "object") return { ok: false, error: "Malformed request." };
  const b = body as Record<string, unknown>;
  if (!isBytes32(b.orderKey)) return { ok: false, error: "Malformed request." };
  if (typeof b.reason !== "number" || !REQUEST_REASONS.some((r) => r.code === b.reason)) return { ok: false, error: "Please choose a reason from the list." };
  if (b.note !== undefined && b.note !== null && (typeof b.note !== "string" || b.note.length > NOTE_MAX * 4)) return { ok: false, error: "The note is too long." };
  if (typeof b.ts !== "number" || !Number.isInteger(b.ts)) return { ok: false, error: "Malformed request." };
  if (Math.abs(nowSec - b.ts) > REQUEST_MAX_AGE_SECONDS) return { ok: false, error: "This request is too old. Please sign it again." };
  if (typeof b.signature !== "string" || !isHex(b.signature) || b.signature.length !== 132) return { ok: false, error: "Invalid signature." };
  const note = sanitizeNote(b.note);
  return { ok: true, request: { orderKey: b.orderKey.toLowerCase() as Hex, reason: b.reason, note, ts: b.ts, signature: b.signature } };
}
