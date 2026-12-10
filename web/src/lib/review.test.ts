import { describe, expect, it } from "vitest";
import type { AuditEntry } from "./audit";
import { logView, pendingReviews } from "./review";

const A = "0x" + "aa".repeat(32);
const B = "0x" + "bb".repeat(32);
let id = 0;
// Newest first, like the log returns them.
const log = (...rows: Partial<AuditEntry>[]): AuditEntry[] =>
  rows.map((r) => ({ id: ++id, at: 1000 - id, orderKey: A as `0x${string}`, payer: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8" as `0x${string}`, reason: 1, note: "", engine: "rules" as const, decision: "approved" as const, message: "m", ...r }));

describe("review queue", () => {
  it("lists escalated requests that nobody has answered", () => {
    const e = log({ orderKey: B as `0x${string}`, decision: "escalated" }, { orderKey: A as `0x${string}`, decision: "escalated" });
    expect(pendingReviews(e).map((x) => x.orderKey)).toEqual([A, B]); // oldest waiting first
  });
  it("drops an escalation once the owner approved or declined it", () => {
    expect(pendingReviews(log({ decision: "approved", engine: "owner" }, { decision: "escalated" }))).toEqual([]);
    expect(pendingReviews(log({ decision: "denied", engine: "owner" }, { decision: "escalated" }))).toEqual([]);
  });
  it("does not list approved or denied requests", () => {
    expect(pendingReviews(log({ decision: "approved" }, { orderKey: B as `0x${string}`, decision: "denied" }))).toEqual([]);
  });
  it("is empty for an empty log", () => {
    expect(pendingReviews([])).toEqual([]);
  });
});

describe("decision log styles", () => {
  it("Approved is green, Denied is red", () => {
    expect(logView(log({ decision: "approved" })[0], [])).toMatchObject({ tone: "good", label: "Approved" });
    expect(logView(log({ decision: "denied" })[0], [])).toMatchObject({ tone: "bad", label: "Denied" });
  });
  it("Escalated is amber, says it is waiting for the shop owner, and is never labelled Denied", () => {
    const v = logView(log({ decision: "escalated" })[0], []);
    expect(v).toEqual({ tone: "warn", label: "Escalated", sub: "Waiting for the shop owner" });
    expect(`${v.label} ${v.sub}`).not.toMatch(/denied/i);
  });
  it("an escalation the owner already answered says so", () => {
    const rows = log({ decision: "denied", engine: "owner" }, { decision: "escalated" });
    expect(logView(rows[1], rows.slice(0, 1))).toMatchObject({ tone: "warn", label: "Escalated", sub: "Owner has answered" });
  });
  it("an answer for a different order does not close the escalation", () => {
    const rows = log({ orderKey: B as `0x${string}`, decision: "approved" }, { decision: "escalated" });
    expect(logView(rows[1], rows.slice(0, 1)).sub).toBe("Waiting for the shop owner");
  });
  it("the three kinds use three different tones", () => {
    const tones = (["approved", "escalated", "denied"] as const).map((d) => logView(log({ decision: d })[0], []).tone);
    expect(new Set(tones).size).toBe(3);
  });
});
