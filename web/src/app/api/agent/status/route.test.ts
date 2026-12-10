import { describe, expect, it, vi } from "vitest";
vi.mock("@/lib/relayer-server", async () => {
  const g = await import("@/lib/relay-guard");
  return { limiter: new g.RateLimiter(), clientIp: () => String(Math.random()) };
});
import { auditLog } from "@/lib/audit";
import { GET } from "./route";

const get = (key: string) => GET(new Request(`http://x/api/agent/status?orderKey=${key}`));
const K = (c: string) => `0x${c.repeat(32)}`;

describe("GET /api/agent/status (survives a reload)", () => {
  it("returns nothing for an order with no request", async () => {
    expect(await (await get(K("01"))).json()).toEqual({ decision: null, message: "" });
  });
  it("remembers an escalation as pending, and only the customer-facing sentence is exposed", async () => {
    auditLog.record({ orderKey: K("02") as `0x${string}`, payer: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8", reason: 1, note: "private", engine: "rules", decision: "escalated", message: "Sent to the shop owner for review." });
    auditLog.remember(K("02"), { decision: "escalated", engine: "rules", message: "Sent to the shop owner for review." });
    const body = await (await get(K("02"))).json();
    expect(body).toEqual({ decision: "escalated", message: "Sent to the shop owner for review." });
    expect(JSON.stringify(body)).not.toMatch(/private|0x7099/);
  });
  it("shows approved and denied", async () => {
    auditLog.remember(K("03"), { decision: "approved", engine: "rules", message: "ok" });
    auditLog.remember(K("04"), { decision: "denied", engine: "rules", message: "no" });
    expect((await (await get(K("03"))).json()).decision).toBe("approved");
    expect((await (await get(K("04"))).json()).decision).toBe("denied");
  });
  it("does not remember a transient failure", async () => {
    auditLog.remember(K("05"), { decision: "blocked", engine: "contract", message: "retry" });
    expect((await (await get(K("05"))).json()).decision).toBeNull();
  });
  it("rejects a malformed key", async () => {
    expect((await get("0x12")).status).toBe(400);
  });
});
