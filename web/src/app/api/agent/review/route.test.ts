import { beforeEach, describe, expect, it, vi } from "vitest";

const OWNER = "0xc72C940d8678053EE36e1844b1Df71A9c6041301";
const STRANGER = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const CUSTOMER = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";
const KEY = `0x${"ab".repeat(32)}`;
const HASH = `0x${"cd".repeat(32)}`;
const m = vi.hoisted(() => ({ recovered: "", tx: {} as Record<string, unknown>, receipt: {} as Record<string, unknown>, logs: [] as unknown[], readContract: vi.fn() }));
vi.mock("viem", async (orig) => ({
  ...(await orig<typeof import("viem")>()),
  recoverMessageAddress: async () => m.recovered,
  parseEventLogs: () => m.logs,
  createPublicClient: () => ({ readContract: m.readContract, getTransaction: async () => m.tx, getTransactionReceipt: async () => m.receipt }),
  http: () => ({}),
}));
vi.mock("@/lib/env", () => ({ defaultNetwork: { chain: { id: 44005 }, reversa: "0x33648b39DB3Ed349d05337aeFFD40866DDD0f80D" } }));
vi.mock("@/lib/relayer-server", async () => {
  const g = await import("@/lib/server-guards");
  return { limiter: new g.RateLimiter(), clientIp: () => String(Math.random()) };
});

import { auditLog } from "@/lib/audit";
import { POST } from "./route";

const SIG = `0x${"11".repeat(64)}1b`;
const post = (b: unknown) => POST(new Request("http://x/api/agent/review", { method: "POST", body: JSON.stringify(b) }));
const now = () => Math.floor(Date.now() / 1000);
let n = 0;
const newKey = () => `0x${(++n).toString(16).padStart(64, "0")}`;

beforeEach(() => {
  m.readContract.mockImplementation(async ({ functionName }: { functionName: string }) =>
    functionName === "owner" ? OWNER : { payer: CUSTOMER, amount: 250_000n, refunded: 0n, paidAt: 1n, releaseAt: 9_999_999_999n, settled: false },
  );
  m.tx = { from: OWNER };
  m.receipt = { status: "success", to: "0x33648b39DB3Ed349d05337aeFFD40866DDD0f80D", logs: [] };
  m.logs = [{ args: { amount: 250_000n, reason: 2 } }];
});

describe("POST /api/agent/review", () => {
  it("decline: only the owner's signature counts", async () => {
    const key = newKey();
    m.recovered = STRANGER;
    expect((await post({ action: "decline", orderKey: key, ts: now(), signature: SIG })).status).toBe(403);
    expect((await auditLog.status(key)).decision).toBeNull();
  });

  it("decline by the owner records a denial the customer will see", async () => {
    const key = newKey();
    await auditLog.resolve(key, { decision: "escalated", engine: "rules", message: "Sent to the shop owner for review." });
    m.recovered = OWNER.toLowerCase();
    const res = await post({ action: "decline", orderKey: key, ts: now(), signature: SIG });
    expect(res.status).toBe(200);
    expect(await auditLog.status(key)).toEqual({ decision: "denied", message: "The shop owner reviewed your request and declined it." });
    expect((await auditLog.list())[0]).toMatchObject({ orderKey: key, decision: "denied", engine: "owner" });
  });

  it("decline needs a fresh signature", async () => {
    m.recovered = OWNER;
    expect((await post({ action: "decline", orderKey: newKey(), ts: now() - 1000, signature: SIG })).status).toBe(401);
    expect((await post({ action: "decline", orderKey: newKey() })).status).toBe(401);
  });

  it("approve: the refund transaction must be the owner's, successful, sent to Reversa, and refund this order", async () => {
    const key = newKey();
    m.tx = { from: STRANGER };
    expect((await post({ action: "approve", orderKey: key, hash: HASH })).status).toBe(403);
    m.tx = { from: OWNER };
    m.receipt = { status: "reverted", to: "0x33648b39DB3Ed349d05337aeFFD40866DDD0f80D", logs: [] };
    expect((await post({ action: "approve", orderKey: key, hash: HASH })).status).toBe(409);
    m.receipt = { status: "success", to: "0x0000000000000000000000000000000000000001", logs: [] };
    expect((await post({ action: "approve", orderKey: key, hash: HASH })).status).toBe(409);
    m.receipt = { status: "success", to: "0x33648b39DB3Ed349d05337aeFFD40866DDD0f80D", logs: [] };
    m.logs = [];
    expect((await post({ action: "approve", orderKey: key, hash: HASH })).status).toBe(409);
    expect((await auditLog.status(key)).decision).toBeNull();
  });

  it("approve by the owner moves the request from escalated to approved", async () => {
    const key = newKey();
    await auditLog.resolve(key, { decision: "escalated", engine: "rules", message: "Sent to the shop owner for review." });
    expect((await post({ action: "approve", orderKey: key, hash: HASH })).status).toBe(200);
    expect((await auditLog.status(key)).decision).toBe("approved");
    expect((await auditLog.list())[0]).toMatchObject({ decision: "approved", engine: "owner", amount: "250000", hash: HASH });
  });

  it("refuses malformed requests and unknown orders", async () => {
    expect((await post({ action: "approve", orderKey: "0x12", hash: HASH })).status).toBe(400);
    expect((await post({ action: "nope", orderKey: newKey() })).status).toBe(400);
    m.readContract.mockImplementation(async ({ functionName }: { functionName: string }) => (functionName === "owner" ? OWNER : { payer: "0x0000000000000000000000000000000000000000" }));
    expect((await post({ action: "approve", orderKey: newKey(), hash: HASH })).status).toBe(404);
  });
});
