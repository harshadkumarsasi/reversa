import { describe, expect, it } from "vitest";
import { BUDGET_WINDOW_SECONDS, describeAgent, gaugeShares, type AgentRaw } from "./agent";
import { AuditLog } from "./audit";
import { MemoryStore } from "./store";

const AGENT = "0xd0B6F74D8D9d0FB1C055C899B4c60404E7cE1451";
const raw = (o: Partial<AgentRaw> = {}): AgentRaw => ({ agent: AGENT, active: true, expiry: 2000n, perRefundMax: 200_000n, dailyBudget: 500_000n, totalBudget: 1_000_000n, totalSpent: 0n, windowStart: 1000n, windowSpent: 0n, ...o });

describe("agent panel numbers", () => {
  it("is Active before expiry and Expired from the expiry second on", () => {
    expect(describeAgent(raw(), 1999).state).toBe("Active");
    expect(describeAgent(raw(), 2000).state).toBe("Expired");
  });
  it("is Revoked when switched off, and Not set without an address", () => {
    expect(describeAgent(raw({ active: false }), 1500).state).toBe("Revoked");
    expect(describeAgent(raw({ agent: "0x0000000000000000000000000000000000000000" }), 1500).state).toBe("Not set");
  });
  it("remaining is the smaller of the daily and lifetime amounts left", () => {
    const v = describeAgent(raw({ windowSpent: 100_000n, totalSpent: 900_000n }), 1500);
    expect(v.dailyRemaining).toBe(400_000n);
    expect(v.lifetimeRemaining).toBe(100_000n);
    expect(v.remaining).toBe(100_000n);
  });
  it("the daily budget comes back once the 24 hour window has ended", () => {
    const end = 1000 + BUDGET_WINDOW_SECONDS;
    expect(describeAgent(raw({ windowSpent: 500_000n }), end - 1).dailyRemaining).toBe(0n);
    expect(describeAgent(raw({ windowSpent: 500_000n }), end).dailyRemaining).toBe(500_000n);
  });
  it("never goes below zero", () => {
    expect(describeAgent(raw({ totalSpent: 2_000_000n }), 1500).lifetimeRemaining).toBe(0n);
  });
  it("gauge shares add up and cope with a zero budget", () => {
    expect(gaugeShares({ totalBudget: 1_000_000n, totalSpent: 250_000n })).toEqual({ used: 25, left: 75 });
    expect(gaugeShares({ totalBudget: 0n, totalSpent: 0n })).toEqual({ used: 0, left: 0 });
    expect(gaugeShares({ totalBudget: 100n, totalSpent: 500n }).used).toBe(100);
  });
});

describe("decision log", () => {
  const entry = (n: number) => ({ orderKey: `0x${String(n).padStart(64, "0")}` as const, payer: AGENT as `0x${string}`, reason: 1, note: "x".repeat(300), engine: "rules" as const, decision: "approved" as const, message: "ok" });
  const fresh = () => { const store = new MemoryStore(); return new AuditLog(() => 1_000_000, () => store); };
  it("lists newest first, shortens notes and keeps at most 200", async () => {
    const log = fresh();
    for (let i = 0; i < 205; i++) await log.record(entry(i));
    const list = await log.list();
    expect(list).toHaveLength(200);
    expect(list[0].orderKey).toBe(entry(204).orderKey);
    expect(list[0].note.length).toBe(120);
  });
  it("remembers approved and denied answers as final, but lets a blocked one be retried", async () => {
    const log = fresh();
    await log.remember("0xAA", { decision: "denied", engine: "rules", message: "no" });
    await log.remember("0xBB", { decision: "blocked", engine: "contract", message: "later" });
    await log.remember("0xCC", { decision: "approved", engine: "rules", message: "yes", amount: 50_000n });
    expect((await log.final("0xaa"))?.decision).toBe("denied");
    expect(await log.final("0xbb")).toBeUndefined();
    const c = await log.final("0xCC");
    expect(c?.decision).toBe("approved");
    expect(c?.amount).toBe(50_000n); // a bigint goes into the store as a string and comes back as a bigint
  });
});
