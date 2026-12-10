import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const SIGNER = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";
const AGENT = "0xd0B6F74D8D9d0FB1C055C899B4c60404E7cE1451";
const HASH = `0x${"cd".repeat(32)}`;
const m = vi.hoisted(() => ({
  pub: { readContract: vi.fn(), getBlock: vi.fn(), simulateContract: vi.fn() },
  wallet: { writeContract: vi.fn() },
}));
vi.mock("viem", async (orig) => ({
  ...(await orig<typeof import("viem")>()),
  createPublicClient: () => m.pub,
  createWalletClient: () => m.wallet,
  http: () => ({}),
  recoverMessageAddress: async () => SIGNER,
}));
vi.mock("@/lib/env", () => ({ defaultNetwork: { chain: { id: 44005 }, reversa: "0x33648b39DB3Ed349d05337aeFFD40866DDD0f80D", hasExplorer: false } }));
vi.mock("@/lib/agent-server", async () => {
  const g = await import("@/lib/server-guards");
  return { agentAccount: () => ({ address: "0xd0B6F74D8D9d0FB1C055C899B4c60404E7cE1451" }), agentCap: new g.DailyCap("agent", 50) };
});
vi.mock("@/lib/relayer-server", async () => {
  const g = await import("@/lib/server-guards");
  return { limiter: new g.RateLimiter(), clientIp: () => String(Math.random()) };
});

import { auditLog } from "@/lib/audit";
import { MemoryStore, setStoreForTests, type Store } from "@/lib/store";
import { failingStore } from "@/lib/store-test-utils";
import { GET, POST } from "./route";

const now = () => Math.floor(Date.now() / 1000);
let n = 0;
const newKey = () => `0x${(++n).toString(16).padStart(64, "0")}`;
const post = (orderKey: string, reason = 1) =>
  POST(new Request("http://x/api/agent", { method: "POST", body: JSON.stringify({ orderKey, reason, note: "", ts: now(), signature: `0x${"11".repeat(64)}1b` }) }));

beforeEach(() => {
  vi.stubEnv("ANTHROPIC_API_KEY", "");
  setStoreForTests(new MemoryStore());
  Object.values(m.pub).forEach((f) => f.mockReset());
  m.wallet.writeContract.mockReset();
  m.pub.readContract.mockImplementation(async ({ functionName }: { functionName: string }) => {
    if (functionName === "orderOf") return { payer: SIGNER, amount: 100_000n, refunded: 0n, paidAt: 1n, releaseAt: BigInt(now() + 10_000), settled: false };
    if (functionName === "perRefundMax") return 200_000n;
    if (functionName === "previewRefund") return 0;
    throw new Error(`unexpected read ${functionName}`);
  });
  m.pub.getBlock.mockResolvedValue({ timestamp: BigInt(now()) });
  m.pub.simulateContract.mockResolvedValue({});
  m.wallet.writeContract.mockResolvedValue(HASH);
});
afterEach(() => { vi.unstubAllEnvs(); setStoreForTests(undefined); });

describe("POST /api/agent with shared state", () => {
  it("approves once, sends exactly one refund (orderKey, amount, reason), and records the decision", async () => {
    const key = newKey();
    const res = await post(key);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ decision: "approved", hash: HASH, existing: false });
    expect(m.wallet.writeContract).toHaveBeenCalledTimes(1);
    expect(m.wallet.writeContract.mock.calls[0][0]).toMatchObject({ functionName: "refund", args: [key, 100_000n, 1], type: "legacy" });
    expect((await auditLog.status(key)).decision).toBe("approved");
    expect(await auditLog.list()).toHaveLength(1);
  });

  it("asking again returns the same answer and sends nothing more", async () => {
    const key = newKey();
    await post(key);
    const again = await (await post(key)).json();
    expect(again).toMatchObject({ decision: "approved", existing: true });
    expect(m.wallet.writeContract).toHaveBeenCalledTimes(1);
  });

  it("parallel requests for one order cannot both approve it: exactly one refund is sent", async () => {
    const key = newKey();
    const results = await Promise.all([post(key), post(key), post(key), post(key)]);
    const bodies = await Promise.all(results.map((r) => r.json()));
    expect(m.wallet.writeContract).toHaveBeenCalledTimes(1);
    expect(bodies.filter((b) => b.decision === "approved" && b.existing === false)).toHaveLength(1);
    // The others were told to wait (409) or got the finished answer; none sent a second refund.
    for (const [i, r] of results.entries()) expect([200, 409]).toContain(r.status);
    expect(bodies.filter((b, i) => results[i].status === 409).every((b) => /already being made/.test(b.error))).toBe(true);
  });
});

describe("when the shared storage is down", () => {
  it("fails closed: 503 with a clear message, and no refund is sent", async () => {
    setStoreForTests(failingStore());
    const res = await post(newKey());
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.error).toMatch(/temporarily unavailable.*Nothing was sent/);
    expect(JSON.stringify(body)).not.toMatch(/upstash|redis|https?:/i);
    expect(m.wallet.writeContract).not.toHaveBeenCalled();
    expect(m.pub.simulateContract).not.toHaveBeenCalled();
  });

  it("fails closed if only the guard cannot be recorded (the claim), even though other reads work", async () => {
    const base = new MemoryStore();
    const store: Store = { ...base, kind: "redis", get: (k) => base.get(k), set: (k, v, o) => base.set(k, v, o), del: (k) => base.del(k), push: (k, v, o) => base.push(k, v, o), list: (k, l) => base.list(k, l), incr: (k, o) => base.incr(k, o), setIfAbsent: async () => { throw new (await import("@/lib/store")).StoreUnavailable(); } };
    setStoreForTests(store);
    const res = await post(newKey());
    expect(res.status).toBe(503);
    expect(m.wallet.writeContract).not.toHaveBeenCalled();
  });

  it("if the storage fails AFTER the refund was sent, the customer is still told the truth (approved), not 'nothing was sent'", async () => {
    const base = new MemoryStore();
    const store: Store = { kind: "redis", get: (k) => base.get(k), set: (k, v, o) => base.set(k, v, o), del: (k) => base.del(k), list: (k, l) => base.list(k, l), incr: (k, o) => base.incr(k, o), setIfAbsent: (k, v, o) => base.setIfAbsent(k, v, o),
      push: async () => { throw new (await import("@/lib/store")).StoreUnavailable(); } };
    setStoreForTests(store);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await post(newKey());
    expect(res.status).toBe(200);
    expect((await res.json()).decision).toBe("approved");
    expect(m.wallet.writeContract).toHaveBeenCalledTimes(1);
    vi.restoreAllMocks();
  });
});

describe("GET /api/agent", () => {
  it("reports which storage is active, as a word and nothing else (memory here, redis on Vercel)", async () => {
    const body = await (await GET()).json();
    expect(body).toEqual({ enabled: true, claude: false, store: "memory" });
  });
});
