import { describe, expect, it } from "vitest";
import { DailyCap, MIN_SIGNATURE_REMAINING_SECONDS, parseRelayRequest, RateLimiter, relayerKeyProblem, Submissions } from "./relay-guard";

const NOW = 1_800_000_000;
const CHAIN = 44005;
const ORDER_ID = `0x${"ab".repeat(32)}`;
const PAYER = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const SIGNATURE = `0x${"11".repeat(64)}1b`;

const good = (over: Record<string, unknown> = {}) => ({
  chainId: CHAIN,
  sku: "enamel-pin",
  orderId: ORDER_ID,
  payer: PAYER,
  amount: "100000",
  validAfter: "0",
  validBefore: String(NOW + 540),
  signature: SIGNATURE,
  ...over,
});
const parse = (body: unknown) => parseRelayRequest(body, CHAIN, NOW);
const refusal = (body: unknown) => {
  const r = parse(body);
  if (r.ok) throw new Error("expected a refusal");
  return r;
};

describe("relay request validation", () => {
  it("accepts a well-formed request for the right price", () => {
    const r = parse(good());
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.request.amount).toBe(100_000n);
      expect(r.request.v).toBe(27);
      expect(r.request.payer).toBe(PAYER);
    }
  });

  it("accepts a request without a chainId (the default network)", () => {
    expect(parse(good({ chainId: undefined })).ok).toBe(true);
  });

  it("refuses an amount that is not the server's price", () => {
    expect(refusal(good({ amount: "99999" })).error).toMatch(/price/);
    expect(refusal(good({ amount: "100001" })).error).toMatch(/price/);
    expect(refusal(good({ amount: "1" })).error).toMatch(/price/);
    expect(refusal(good({ amount: "0" })).error).toMatch(/price/);
    // Another item's price is not valid for this item.
    expect(refusal(good({ amount: "250000" })).error).toMatch(/price/);
  });

  it("uses the price of the sku in the request, for every item", () => {
    expect(parse(good({ sku: "sticker-pack", amount: "50000" })).ok).toBe(true);
    expect(parse(good({ sku: "canvas-tote", amount: "250000" })).ok).toBe(true);
    expect(parse(good({ sku: "canvas-tote", amount: "50000" })).ok).toBe(false);
  });

  it("refuses unknown items", () => {
    expect(refusal(good({ sku: "gold-bar" })).error).toBe("Unknown item.");
    expect(refusal(good({ sku: undefined })).error).toBe("Unknown item.");
  });

  it("refuses other networks", () => {
    expect(refusal(good({ chainId: 1 })).error).toMatch(/network/);
    expect(refusal(good({ chainId: 440050 })).error).toMatch(/network/);
  });

  it("limits the signature window to 10 minutes", () => {
    expect(parse(good({ validBefore: String(NOW + 600) })).ok).toBe(true);
    expect(refusal(good({ validBefore: String(NOW + 601) })).error).toMatch(/too long/);
    expect(refusal(good({ validBefore: String(NOW + 86_400) })).error).toMatch(/too long/);
  });

  it("refuses a signature that is about to expire or already expired", () => {
    expect(parse(good({ validBefore: String(NOW + MIN_SIGNATURE_REMAINING_SECONDS + 1) })).ok).toBe(true);
    expect(refusal(good({ validBefore: String(NOW + MIN_SIGNATURE_REMAINING_SECONDS) })).error).toMatch(/expire/);
    expect(refusal(good({ validBefore: String(NOW - 5) })).error).toMatch(/expire/);
  });

  it("refuses a signature that is not valid yet", () => {
    expect(refusal(good({ validAfter: String(NOW + 10) })).error).toMatch(/isn't valid yet/);
    expect(parse(good({ validAfter: String(NOW) })).ok).toBe(true);
  });

  it("refuses malformed fields", () => {
    for (const bad of [
      good({ orderId: "0x1234" }),
      good({ orderId: 5 }),
      good({ payer: "0x123" }),
      good({ payer: "0x0000000000000000000000000000000000000000" }),
      good({ payer: undefined }),
      good({ amount: "-1" }),
      good({ amount: "1e5" }),
      good({ amount: 100000 }),
      good({ validBefore: "abc" }),
      good({ signature: "0x1234" }),
      good({ signature: undefined }),
      null,
      "text",
      [],
    ]) {
      expect(parse(bad).ok, JSON.stringify(bad)).toBe(false);
    }
  });

  it("refuses a signature with an impossible recovery id", () => {
    expect(refusal(good({ signature: `0x${"11".repeat(64)}05` })).error).toMatch(/signature/i);
  });

  it("reads v from a 1c suffix", () => {
    const r = parse(good({ signature: `0x${"11".repeat(64)}1c` }));
    expect(r.ok && r.request.v).toBe(28);
  });
});

describe("relayer key", () => {
  const ANVIL_0 = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
  const REAL = "0xd0B6F74D8D9d0FB1C055C899B4c60404E7cE1451";
  it("refuses anvil's public keys on Aevum", () => {
    expect(relayerKeyProblem(ANVIL_0, 44005, [31337, 440050])).toMatch(/anvil/);
    expect(relayerKeyProblem(ANVIL_0.toLowerCase() as `0x${string}`, 44005, [31337, 440050])).toMatch(/anvil/);
  });
  it("allows them on local chains, and allows any other key anywhere", () => {
    expect(relayerKeyProblem(ANVIL_0, 440050, [31337, 440050])).toBeUndefined();
    expect(relayerKeyProblem(REAL, 44005, [31337, 440050])).toBeUndefined();
  });
});

describe("rate limiter", () => {
  it("allows up to max hits per window, then refuses", () => {
    let t = 0;
    const l = new RateLimiter(() => t);
    expect([1, 2, 3].map(() => l.limited("ip:1", 3))).toEqual([false, false, false]);
    expect(l.limited("ip:1", 3)).toBe(true);
  });
  it("keeps buckets apart and forgets after the window", () => {
    let t = 0;
    const l = new RateLimiter(() => t);
    for (let i = 0; i < 4; i++) l.limited("payer:a", 3);
    expect(l.limited("payer:b", 3)).toBe(false);
    t = 60_001;
    expect(l.limited("payer:a", 3)).toBe(false);
  });
});

describe("daily cap", () => {
  it("refuses once the cap is reached and resets on a new UTC day", () => {
    let t = Date.UTC(2026, 11, 10, 12);
    const cap = new DailyCap(2, () => t);
    expect(cap.reached()).toBe(false);
    cap.record();
    cap.record();
    expect(cap.reached()).toBe(true);
    expect(cap.count).toBe(2);
    t = Date.UTC(2026, 11, 11, 0, 0, 1);
    expect(cap.reached()).toBe(false);
    expect(cap.count).toBe(0);
  });
});

describe("idempotency (same order twice never means a second transaction)", () => {
  const HASH = `0x${"cd".repeat(32)}` as const;
  it("lets only one request claim an order", () => {
    const s = new Submissions(() => 0);
    expect(s.claim("44005:k1")).toBe(true);
    expect(s.claim("44005:k1")).toBe(false);
  });
  it("remembers the first result", () => {
    const s = new Submissions(() => 0);
    s.claim("k");
    s.complete("k", HASH);
    expect(s.get("k")?.hash).toBe(HASH);
    expect(s.claim("k")).toBe(false);
  });
  it("keeps different orders apart", () => {
    const s = new Submissions(() => 0);
    expect(s.claim("a")).toBe(true);
    expect(s.claim("b")).toBe(true);
  });
  it("can be released after a failure so the customer can retry", () => {
    const s = new Submissions(() => 0);
    s.claim("k");
    s.release("k");
    expect(s.claim("k")).toBe(true);
  });
  it("gives up a claim that never got a hash, but never one that has a hash", () => {
    let t = 0;
    const s = new Submissions(() => t);
    s.claim("stuck");
    s.claim("sent");
    s.complete("sent", HASH);
    t = 119_000;
    expect(s.claim("stuck")).toBe(false);
    t = 121_000;
    expect(s.claim("stuck")).toBe(true);
    expect(s.claim("sent")).toBe(false);
  });
});

import { MAX_SETTLE_BATCH, parseSettleRequest, settleBlocker } from "./relay-guard";

describe("settle request and eligibility", () => {
  const K = `0x${"ab".repeat(32)}`;
  it("accepts one key or a list, lower-cases and de-duplicates", () => {
    expect(parseSettleRequest({ orderKey: K })).toEqual({ ok: true, orderKeys: [K] });
    expect(parseSettleRequest({ orderKeys: [K, K.toUpperCase().replace("0X", "0x")] })).toEqual({ ok: true, orderKeys: [K] });
  });
  it("refuses empty, malformed and oversized requests", () => {
    expect(parseSettleRequest({}).ok).toBe(false);
    expect(parseSettleRequest({ orderKeys: [] }).ok).toBe(false);
    expect(parseSettleRequest({ orderKeys: ["0x12"] }).ok).toBe(false);
    expect(parseSettleRequest({ orderKeys: Array.from({ length: MAX_SETTLE_BATCH + 1 }, (_, i) => `0x${String(i).padStart(64, "0")}`) }).ok).toBe(false);
    expect(parseSettleRequest(null).ok).toBe(false);
  });
  const order = { payer: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8", amount: 100_000n, refunded: 0n, releaseAt: 1000n, settled: false };
  it("follows the contract's order of checks", () => {
    expect(settleBlocker({ ...order, payer: "0x0000000000000000000000000000000000000000" }, 2000n)).toBe("OrderNotFound");
    expect(settleBlocker({ ...order, settled: true }, 2000n)).toBe("AlreadySettled");
    expect(settleBlocker(order, 999n)).toBe("HoldWindowOpen");
    expect(settleBlocker({ ...order, refunded: 100_000n }, 2000n)).toBe("NothingToSettle");
    expect(settleBlocker(order, 1000n)).toBeNull(); // matured at the exact second
    expect(settleBlocker({ ...order, refunded: 40_000n }, 5000n)).toBeNull();
  });
});
