import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const PAYER = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const HASH = `0x${"cd".repeat(32)}`;
const m = vi.hoisted(() => ({
  pub: { readContract: vi.fn(), simulateContract: vi.fn(), getTransactionReceipt: vi.fn() },
  wallet: { writeContract: vi.fn() },
  capLimit: 100,
}));
vi.mock("viem", async (orig) => ({ ...(await orig<typeof import("viem")>()), createPublicClient: () => m.pub, createWalletClient: () => m.wallet, http: () => ({}) }));
vi.mock("@/lib/env", () => ({ defaultNetwork: { chain: { id: 44005 }, reversa: "0x33648b39DB3Ed349d05337aeFFD40866DDD0f80D", hasExplorer: false } }));
vi.mock("@/lib/relayer-server", async () => {
  const g = await import("@/lib/server-guards");
  return { limiter: new g.RateLimiter(), cap: new g.DailyCap("relayer", 100), submissions: new g.Submissions(), relayer: () => ({ address: "0xd0B6F74D8D9d0FB1C055C899B4c60404E7cE1451" }), clientIp: () => String(Math.random()) };
});

import { MemoryStore, setStoreForTests } from "@/lib/store";
import { failingStore } from "@/lib/store-test-utils";
import { POST } from "./route";

const now = () => Math.floor(Date.now() / 1000);
let n = 0;
const body = (payer = PAYER) => ({ chainId: 44005, sku: "sticker-pack", orderId: `0x${(++n).toString(16).padStart(64, "0")}`, payer, amount: "50000", validAfter: "0", validBefore: String(now() + 540), signature: `0x${"11".repeat(64)}1b` });
const post = (b: unknown) => POST(new Request("http://x/api/relay", { method: "POST", body: JSON.stringify(b) }));

beforeEach(() => {
  setStoreForTests(new MemoryStore());
  m.pub.readContract.mockReset(); m.pub.simulateContract.mockReset(); m.pub.getTransactionReceipt.mockReset(); m.wallet.writeContract.mockReset();
  m.pub.readContract.mockResolvedValue({ payer: "0x0000000000000000000000000000000000000000" }); // order does not exist yet
  m.pub.simulateContract.mockResolvedValue({});
  m.wallet.writeContract.mockResolvedValue(HASH);
});
afterEach(() => setStoreForTests(undefined));

describe("POST /api/relay with shared state", () => {
  it("sends one legacy payWithAuthorization and remembers it", async () => {
    const b = body();
    const res = await post(b);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ hash: HASH, existing: false, status: "submitted" });
    expect(m.wallet.writeContract.mock.calls[0][0]).toMatchObject({ functionName: "payWithAuthorization", type: "legacy" });
  });

  it("the same order sent in parallel (or again later) causes exactly one transaction", async () => {
    const b = body();
    const rs = await Promise.all([post(b), post(b)]); // two now and one later = 3, the per-payer limit
    expect(m.wallet.writeContract).toHaveBeenCalledTimes(1);
    expect((await Promise.all(rs.map((r) => r.json()))).filter((j) => j.existing === false)).toHaveLength(1);
    // later: the stored result is returned (the order is not on chain yet in this fake, so it comes from the idempotency memory)
    m.pub.getTransactionReceipt.mockResolvedValue({ status: "success" });
    const again = await (await post(b)).json();
    expect(again).toMatchObject({ existing: true, hash: HASH });
    expect(m.wallet.writeContract).toHaveBeenCalledTimes(1);
  });
});

describe("when the shared storage is down", () => {
  it("fails closed: 503 with a clear message, nothing simulated or sent", async () => {
    setStoreForTests(failingStore());
    const res = await post(body());
    expect(res.status).toBe(503);
    expect((await res.json()).error).toMatch(/temporarily unavailable.*Nothing was sent/);
    expect(m.wallet.writeContract).not.toHaveBeenCalled();
    expect(m.pub.simulateContract).not.toHaveBeenCalled();
  });
});
