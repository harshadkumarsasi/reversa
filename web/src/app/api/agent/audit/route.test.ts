import { beforeEach, describe, expect, it, vi } from "vitest";

const OWNER = "0xc72C940d8678053EE36e1844b1Df71A9c6041301";
const STRANGER = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const m = vi.hoisted(() => ({ recovered: "", readContract: vi.fn() }));
vi.mock("viem", async (orig) => ({
  ...(await orig<typeof import("viem")>()),
  recoverMessageAddress: async () => m.recovered,
  createPublicClient: () => ({ readContract: m.readContract }),
  http: () => ({}),
}));
vi.mock("@/lib/env", () => ({ defaultNetwork: { chain: { id: 44005 }, reversa: "0x33648b39DB3Ed349d05337aeFFD40866DDD0f80D" } }));
vi.mock("@/lib/relayer-server", async () => {
  const g = await import("@/lib/server-guards");
  return { limiter: new g.RateLimiter(), clientIp: () => String(Math.random()) };
});

import { auditLog } from "@/lib/audit";
import { setStoreForTests } from "@/lib/store";
import { failingStore } from "@/lib/store-test-utils";
import { GET } from "./route";

const SIG = `0x${"11".repeat(64)}1b`;
const get = (h: Record<string, string> = {}) => GET(new Request("http://x/api/agent/audit", { headers: h }));
const signed = () => ({ "x-audit-ts": String(Math.floor(Date.now() / 1000)), "x-audit-signature": SIG });

beforeEach(async () => {
  m.readContract.mockResolvedValue(OWNER);
  await auditLog.record({ orderKey: `0x${"ab".repeat(32)}`, payer: STRANGER, reason: 1, note: "private note", engine: "rules", decision: "approved", message: "ok" });
});

describe("GET /api/agent/audit (owner only)", () => {
  it("refuses without a signature", async () => {
    expect((await get()).status).toBe(401);
  });
  it("refuses a stale signature", async () => {
    expect((await get({ "x-audit-ts": String(Math.floor(Date.now() / 1000) - 1000), "x-audit-signature": SIG })).status).toBe(401);
  });
  it("refuses a valid signature from a wallet that is not the owner", async () => {
    m.recovered = STRANGER;
    const res = await get(signed());
    expect(res.status).toBe(403);
    expect(JSON.stringify(await res.json())).not.toMatch(/private note/);
  });
  it("returns the log to the owner, whatever the letter case", async () => {
    m.recovered = OWNER.toLowerCase();
    const res = await get(signed());
    expect(res.status).toBe(200);
    expect((await res.json()).entries[0].note).toBe("private note");
  });

  it("when the shared storage is down it still answers (fail open, read-only): an empty log flagged as unavailable", async () => {
    m.recovered = OWNER;
    setStoreForTests(failingStore());
    const res = await get(signed());
    setStoreForTests(undefined);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ entries: [], unavailable: true });
  });
});
