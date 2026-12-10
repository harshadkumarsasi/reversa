import type { Address, Hex } from "viem";
import type { Outcome } from "./agent-flow";

/**
 * The decision log: every refund request the assistant handled, newest first, shown on the merchant dashboard.
 *
 * IN-MEMORY: it lives in one server process and is lost on a restart or cold start (and each serverless instance
 * has its own). The refunds themselves are permanent on chain (Refunded events); this is the "why" next to them.
 * Move it to a database before relying on it. Also keeps one final decision per order, so asking again can not
 * re-roll a "no" (see docs/RELAYER.md for the same limitation).
 */
export interface AuditEntry {
  id: number;
  at: number;
  orderKey: Hex;
  payer: Address;
  reason: number;
  /** Sanitised, cut to 120 characters. Untrusted text: render it as plain text only. */
  note: string;
  engine: Outcome["engine"];
  decision: Outcome["decision"];
  amount?: string;
  code?: number;
  message: string;
  detail?: string;
  hash?: Hex;
}

const MAX_ENTRIES = 200;

export class AuditLog {
  private entries: AuditEntry[] = [];
  private decided = new Map<string, Outcome>();
  private next = 1;
  constructor(private now: () => number = Date.now) {}

  record(e: Omit<AuditEntry, "id" | "at">): AuditEntry {
    const entry: AuditEntry = { ...e, id: this.next++, at: Math.floor(this.now() / 1000), note: e.note.slice(0, 120) };
    this.entries.unshift(entry);
    if (this.entries.length > MAX_ENTRIES) this.entries.length = MAX_ENTRIES;
    return entry;
  }
  list(): AuditEntry[] {
    return [...this.entries];
  }
  /** A final decision (approved or denied) for this order, if one was made. */
  final(orderKey: string): Outcome | undefined {
    return this.decided.get(orderKey.toLowerCase());
  }
  /** The current state of a refund request for this order, for the receipt page. Public: no note, no addresses. */
  status(orderKey: string): { decision: "approved" | "escalated" | "denied" | null; message: string } {
    const o = this.decided.get(orderKey.toLowerCase());
    if (!o || o.decision === "blocked") return { decision: null, message: "" };
    return { decision: o.decision, message: o.message };
  }
  /** The owner settles an escalated request. Overrides the earlier (escalated) answer. */
  resolve(orderKey: string, o: Outcome) {
    this.decided.set(orderKey.toLowerCase(), o);
  }
  /** Remembers approved, escalated and denied decisions. "blocked" (a transient failure) stays retryable. */
  remember(orderKey: string, o: Outcome) {
    if (o.decision !== "blocked") this.decided.set(orderKey.toLowerCase(), o);
  }
}

export const auditLog = new AuditLog();
