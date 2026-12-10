import { describe, expect, it, vi } from "vitest";
vi.mock("@/lib/relayer-server", async () => {
  const g = await import("@/lib/server-guards");
  return { limiter: new g.RateLimiter(), clientIp: () => String(Math.random()) };
});
import { auditLog } from "@/lib/audit";
import { setStoreForTests } from "@/lib/store";
import { failingStore } from "@/lib/store-test-utils";
import { GET } from "./route";

const get = (key: string) => GET(new Request(`http://x/api/agent/status?orderKey=${key}`));
const K = (c: string) => `0x${c.repeat(32)}`;

describe("GET /api/agent/status (survives a reload)", () => {
  it("returns nothing for an order with no request", async () => {
    expect(await (await get(K("01"))).json()).toEqual({ decision: null, message: "" });
  });
  it("remembers an escalation as pending, and only the customer-facing sentence is exposed", async () => {
    await auditLog.record({ orderKey: K("02") as `0x${string}`, payer: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8", reason: 1, note: "private", engine: "rules", decision: "escalated", message: "Sent to the shop owner for review." });
    await auditLog.remember(K("02"), { decision: "escalated", engine: "rules", message: "Sent to the shop owner for review." });
    const body = await (await get(K("02"))).json();
    expect(body).toEqual({ decision: "escalated", message: "Sent to the shop owner for review." });
    expect(JSON.stringify(body)).not.toMatch(/private|0x7099/);
  });
  it("shows approved and denied", async () => {
    await auditLog.remember(K("03"), { decision: "approved", engine: "rules", message: "ok" });
    await auditLog.remember(K("04"), { decision: "denied", engine: "rules", message: "no" });
    expect((await (await get(K("03"))).json()).decision).toBe("approved");
    expect((await (await get(K("04"))).json()).decision).toBe("denied");
  });
  it("does not remember a transient failure", async () => {
    await auditLog.remember(K("05"), { decision: "blocked", engine: "contract", message: "retry" });
    expect((await (await get(K("05"))).json()).decision).toBeNull();
  });
  it("rejects a malformed key", async () => {
    expect((await get("0x12")).status).toBe(400);
  });
});

describe("when the shared storage is down (a read-only view fails OPEN)", () => {
  it("answers 'no request recorded' and says the storage is unavailable, instead of breaking the receipt page", async () => {
    setStoreForTests(failingStore());
    const res = await get(K("09"));
    setStoreForTests(undefined);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ decision: null, message: "", unavailable: true });
  });
});
