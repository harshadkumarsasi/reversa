import type { Address, Hex } from "viem";
import type { Outcome } from "./agent-flow";
import { appStore } from "./server-state";
import { LIMITS, TTL, type Store } from "./store";

/**
 * The decision log: every refund request the assistant handled, newest first, shown on the merchant dashboard (the review queue
 * is the escalated entries nobody has answered). Also remembers one final decision per order, so asking again cannot re-roll a
 * "no", and holds the atomic "being decided right now" marker that stops two parallel requests from both acting on one order.
 *
 * Kept in the shared store (Upstash Redis on Vercel), namespaced by chain and contract: it survives cold starts and is the same on
 * every instance. Decision log and decisions live 30 days; the log keeps at most 200 entries. Nothing secret is stored: no keys,
 * no signatures, no IP addresses; the customer's note is cut to 120 characters.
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

/** An Outcome as stored: JSON-safe (the amount is a string, not a bigint). */
type StoredOutcome = Omit<Outcome, "amount"> & { amount?: string };
const toStored = (o: Outcome): StoredOutcome => ({ ...o, amount: o.amount?.toString() });
const fromStored = (o: StoredOutcome): Outcome => ({ ...o, amount: o.amount !== undefined ? BigInt(o.amount) : undefined });

export class AuditLog {
  constructor(
    private now: () => number = Date.now,
    private store: () => Store = () => appStore,
  ) {}
  private decidedKey = (orderKey: string) => `decided:${orderKey.toLowerCase()}`;

  async record(e: Omit<AuditEntry, "id" | "at">): Promise<AuditEntry> {
    const s = this.store();
    const id = await s.incr("log:seq", { ttlSeconds: TTL.decisions });
    const entry: AuditEntry = { ...e, id, at: Math.floor(this.now() / 1000), note: e.note.slice(0, 120) };
    await s.push("log", entry, { max: LIMITS.logEntries, ttlSeconds: TTL.decisions });
    return entry;
  }
  /** Newest first. */
  async list(): Promise<AuditEntry[]> {
    return this.store().list<AuditEntry>("log", LIMITS.logEntries);
  }

  /** A final decision (approved, escalated or denied) for this order, if one was made. */
  async final(orderKey: string): Promise<Outcome | undefined> {
    const o = await this.store().get<StoredOutcome>(this.decidedKey(orderKey));
    return o ? fromStored(o) : undefined;
  }
  /** The state of a refund request for this order, for the receipt page. Public: no note, no addresses. */
  async status(orderKey: string): Promise<{ decision: "approved" | "escalated" | "denied" | null; message: string }> {
    const o = await this.final(orderKey);
    if (!o || o.decision === "blocked") return { decision: null, message: "" };
    return { decision: o.decision, message: o.message };
  }
  /** Remembers approved, escalated and denied decisions. "blocked" (a transient failure) stays retryable. */
  async remember(orderKey: string, o: Outcome): Promise<void> {
    if (o.decision !== "blocked") await this.store().set(this.decidedKey(orderKey), toStored(o), { ttlSeconds: TTL.decisions });
  }
  /** The owner settles an escalated request. Overrides the earlier (escalated) answer. */
  async resolve(orderKey: string, o: Outcome): Promise<void> {
    await this.store().set(this.decidedKey(orderKey), toStored(o), { ttlSeconds: TTL.decisions });
  }

  /**
   * Atomically marks this order as "being decided now" (SET NX, 2 minute expiry). Exactly one of any number of parallel requests gets
   * true; the others must not act. Called BEFORE anything is sent, so no refund can start without its guard being recorded.
   */
  async claim(orderKey: string): Promise<boolean> {
    return this.store().setIfAbsent(`claim:${orderKey.toLowerCase()}`, { at: this.now() }, { ttlSeconds: TTL.claim });
  }
  async releaseClaim(orderKey: string): Promise<void> {
    await this.store().del(`claim:${orderKey.toLowerCase()}`);
  }
}

export const auditLog = new AuditLog();
