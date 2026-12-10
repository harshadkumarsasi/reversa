import type { AuditEntry } from "./audit";

/** Review queue and decision-log styling, as pure functions (tested). `entries` is newest first, as the log returns it. */

const FINAL = new Set(["approved", "denied"]);

/** Escalated requests nobody has answered yet: the newest entry for that order is still "escalated". Oldest waiting first. */
export function pendingReviews(entries: AuditEntry[]): AuditEntry[] {
  const seen = new Set<string>();
  const pending: AuditEntry[] = [];
  for (const e of entries) {
    const key = e.orderKey.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    if (e.decision === "escalated") pending.push(e);
  }
  return pending.reverse();
}

export interface LogView {
  tone: "good" | "warn" | "bad" | "neutral";
  label: string;
  /** Small second line. */
  sub?: string;
}

/**
 * How one log row looks. Three kinds, always distinct:
 *  Approved (green), Escalated (amber, never "Denied"), Denied (red).
 * `newer` are the entries logged AFTER this one (for the same order or not); an escalation is "waiting" only if none of
 * the newer entries for its order is a final answer.
 */
export function logView(e: AuditEntry, newer: AuditEntry[]): LogView {
  switch (e.decision) {
    case "approved":
      return { tone: "good", label: "Approved" };
    case "denied":
      return { tone: "bad", label: "Denied" };
    case "escalated": {
      const answered = newer.some((n) => n.orderKey.toLowerCase() === e.orderKey.toLowerCase() && FINAL.has(n.decision));
      return answered ? { tone: "warn", label: "Escalated", sub: "Owner has answered" } : { tone: "warn", label: "Escalated", sub: "Waiting for the shop owner" };
    }
    default:
      return { tone: "neutral", label: "Not sent", sub: "Failed to send, can be retried" };
  }
}
