import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  pub: { readContract: vi.fn(), getBlock: vi.fn(), simulateContract: vi.fn(), getTransactionReceipt: vi.fn() },
  wallet: { writeContract: vi.fn() },
}));
vi.mock("viem", async (orig) => ({ ...(await orig<typeof import("viem")>()), createPublicClient: () => m.pub, createWalletClient: () => m.wallet, http: () => ({}) }));
vi.mock("@/lib/env", () => ({ defaultNetwork: { chain: { id: 44005 }, reversa: "0x33648b39DB3Ed349d05337aeFFD40866DDD0f80D", hasExplorer: false } }));
vi.mock("@/lib/relayer-server", async () => {
  const g = await import("@/lib/server-guards");
  return { limiter: new g.RateLimiter(), cap: new g.DailyCap("relayer", 100), submissions: new g.Submissions(), relayer: () => ({ address: "0xd0B6F74D8D9d0FB1C055C899B4c60404E7cE1451" }), clientIp: () => String(Math.random()) };
});

import { setStoreForTests } from "@/lib/store";
import { failingStore } from "@/lib/store-test-utils";
import { POST } from "./route";

const PAYER = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const HASH = `0x${"cd".repeat(32)}`;
let n = 0;
const newKey = () => `0x${(++n).toString(16).padStart(64, "0")}`;
const post = (body: unknown) => POST(new Request("http://x/api/settle", { method: "POST", body: JSON.stringify(body) }));
const order = (over: Record<string, unknown> = {}) => ({ payer: PAYER, amount: 100_000n, refunded: 0n, paidAt: 1n, releaseAt: 1000n, settled: false, ...over });

beforeEach(() => {
  Object.values(m.pub).forEach((f) => f.mockReset());
  m.wallet.writeContract.mockReset();
  m.pub.readContract.mockResolvedValue(order());
  m.pub.getBlock.mockResolvedValue({ timestamp: 2000n });
  m.pub.simulateContract.mockResolvedValue({});
  m.pub.getTransactionReceipt.mockResolvedValue({ status: "success" });
  m.wallet.writeContract.mockResolvedValue(HASH);
});

describe("POST /api/settle", () => {
  it("refuses an order that is still on hold: nothing is simulated or sent", async () => {
    m.pub.getBlock.mockResolvedValue({ timestamp: 999n });
    const res = await post({ orderKey: newKey() });
    const { results } = await res.json();
    expect(results[0]).toMatchObject({ ok: false });
    expect(results[0].error).toMatch(/hold window is still open/);
    expect(m.pub.simulateContract).not.toHaveBeenCalled();
    expect(m.wallet.writeContract).not.toHaveBeenCalled();
  });

  it("settles a matured order: simulates first, then sends a legacy settle(orderKey)", async () => {
    const key = newKey();
    const { results } = await (await post({ orderKey: key })).json();
    expect(results[0]).toMatchObject({ ok: true, existing: false, status: "submitted", hash: HASH });
    expect(m.pub.simulateContract).toHaveBeenCalledTimes(1);
    expect(m.wallet.writeContract).toHaveBeenCalledTimes(1);
    expect(m.wallet.writeContract.mock.calls[0][0]).toMatchObject({ functionName: "settle", args: [key], type: "legacy" });
    expect(m.pub.simulateContract.mock.invocationCallOrder[0]).toBeLessThan(m.wallet.writeContract.mock.invocationCallOrder[0]);
  });

  it("is idempotent: the same order twice sends one transaction", async () => {
    const key = newKey();
    await post({ orderKey: key });
    const { results } = await (await post({ orderKey: key })).json();
    expect(results[0]).toMatchObject({ ok: true, existing: true, hash: HASH });
    expect(m.wallet.writeContract).toHaveBeenCalledTimes(1);
  });

  it("returns 'settled' without sending when the chain says it is already settled", async () => {
    m.pub.readContract.mockResolvedValue(order({ settled: true }));
    const { results } = await (await post({ orderKey: newKey() })).json();
    expect(results[0]).toMatchObject({ ok: true, existing: true, status: "settled" });
    expect(m.wallet.writeContract).not.toHaveBeenCalled();
  });

  it("does not send when the simulation fails, and allows a retry", async () => {
    const key = newKey();
    m.pub.simulateContract.mockRejectedValueOnce(new Error("would revert"));
    const first = await (await post({ orderKey: key })).json();
    expect(first.results[0]).toMatchObject({ ok: false, error: "would revert" });
    expect(m.wallet.writeContract).not.toHaveBeenCalled();
    const retry = await (await post({ orderKey: key })).json();
    expect(retry.results[0].ok).toBe(true);
    expect(m.wallet.writeContract).toHaveBeenCalledTimes(1);
  });

  it("releases several orders at once and reports each one", async () => {
    const keys = [newKey(), newKey(), newKey()];
    const { results } = await (await post({ orderKeys: keys })).json();
    expect(results.map((r: { orderKey: string }) => r.orderKey)).toEqual(keys);
    expect(m.wallet.writeContract).toHaveBeenCalledTimes(3);
  });

  it("only ever calls Reversa.settle", async () => {
    await post({ orderKeys: [newKey(), newKey()] });
    for (const call of m.wallet.writeContract.mock.calls) expect(call[0].functionName).toBe("settle");
  });

  it("rate limits attempts on one order", async () => {
    m.pub.simulateContract.mockRejectedValue(new Error("no"));
    const key = newKey();
    for (let i = 0; i < 3; i++) await post({ orderKey: key });
    const { results } = await (await post({ orderKey: key })).json();
    expect(results[0].error).toMatch(/Too many attempts/);
  });

  it("rejects malformed bodies with 400 before touching the chain", async () => {
    for (const bad of [{}, { orderKey: "0x12" }, { orderKeys: [] }, { orderKeys: Array.from({ length: 11 }, newKey) }]) {
      expect((await post(bad)).status).toBe(400);
    }
    expect(m.pub.readContract).not.toHaveBeenCalled();
  });
});

describe("when the shared storage is down", () => {
  it("fails closed: 503 with a clear message, and nothing is sent", async () => {
    setStoreForTests(failingStore());
    const res = await post({ orderKey: newKey() });
    setStoreForTests(undefined);
    expect(res.status).toBe(503);
    expect((await res.json()).error).toMatch(/temporarily unavailable.*Nothing was sent/);
    expect(m.wallet.writeContract).not.toHaveBeenCalled();
    expect(m.pub.simulateContract).not.toHaveBeenCalled();
  });
});
