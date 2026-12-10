import { describe, expect, it } from "vitest";
import { deriveReceipt, refundReason, type ReceiptInput } from "./receipt";

const OWNER = "0xc72C940d8678053EE36e1844b1Df71A9c6041301";
const AGENT = "0xd0B6F74D8D9d0FB1C055C899B4c60404E7cE1451";
const HASH = `0x${"ab".repeat(32)}` as const;
const base = (over: Partial<ReceiptInput> = {}): ReceiptInput => ({
  order: { payer: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8", amount: 100_000n, refunded: 0n, paidAt: 1000n, releaseAt: 1300n, settled: false },
  status: "Held",
  now: 1100,
  owner: OWNER,
  symbol: "tUSD8",
  decimals: 6,
  paid: { hash: HASH, block: 1n },
  refunds: [],
  ...over,
});

describe("receipt status in plain language", () => {
  it("held: counts down the hold window", () => {
    const v = deriveReceipt(base());
    expect(v.label).toBe("Held safely");
    expect(v.remaining).toBe(200);
    expect(v.explanation).toMatch(/3:20/);
    expect(v.terminal).toBe(false);
    expect(v.items.map((i) => [i.id, i.state])).toEqual([["paid", "done"], ["hold", "active"], ["settle", "pending"]]);
  });

  it("held, window over: waiting for release, not final", () => {
    const v = deriveReceipt(base({ now: 1300 }));
    expect(v.label).toBe("Ready to release");
    expect(v.remaining).toBe(0);
    expect(v.terminal).toBe(false);
    expect(v.items.at(-1)).toMatchObject({ id: "settle", state: "active" });
  });

  it("partially refunded", () => {
    const v = deriveReceipt(
      base({
        status: "PartiallyRefunded",
        order: { ...base().order, refunded: 40_000n },
        refunds: [{ hash: HASH, block: 2n, amount: 40_000n, reason: 2, by: AGENT }],
      }),
    );
    expect(v.label).toBe("Partly refunded");
    expect(v.explanation).toMatch(/0\.04 tUSD8 was returned/);
    expect(v.explanation).toMatch(/0\.06 tUSD8 is still held/);
    const refund = v.items.find((i) => i.id === "refund-0");
    expect(refund?.detail).toMatch(/refund assistant/);
    expect(refund?.detail).toMatch(/Not as described/);
    expect(v.terminal).toBe(false);
  });

  it("refunded in full: final, the shop received nothing", () => {
    const v = deriveReceipt(
      base({
        status: "Refunded",
        order: { ...base().order, refunded: 100_000n },
        refunds: [{ hash: HASH, block: 2n, amount: 100_000n, reason: 1, by: OWNER }],
      }),
    );
    expect(v.label).toBe("Refunded");
    expect(v.terminal).toBe(true);
    expect(v.explanation).toMatch(/shop received nothing/);
    expect(v.items.map((i) => i.id)).toEqual(["paid", "hold", "refund-0"]);
    expect(v.items[2]).toMatchObject({ title: "Refunded in full" });
    expect(v.items[2].detail).toMatch(/by the shop\./);
  });

  it("settled: final, shows what the shop and the fee received", () => {
    const v = deriveReceipt(
      base({
        status: "Settled",
        now: 2000,
        order: { ...base().order, settled: true },
        settled: { hash: HASH, block: 3n, toMerchant: 99_500n, fee: 500n },
      }),
    );
    expect(v.label).toBe("Completed");
    expect(v.terminal).toBe(true);
    expect(v.items.at(-1)?.detail).toMatch(/0\.0995 tUSD8 paid to the shop, 0\.0005 tUSD8 as a service fee/);
  });

  it("settled after a partial refund mentions both", () => {
    const v = deriveReceipt(
      base({
        status: "Settled",
        now: 2000,
        order: { ...base().order, settled: true, refunded: 50_000n },
        refunds: [{ hash: HASH, block: 2n, amount: 50_000n, reason: 0, by: OWNER }],
        settled: { hash: HASH, block: 3n, toMerchant: 49_750n, fee: 250n },
      }),
    );
    expect(v.explanation).toMatch(/0\.04975 tUSD8 after a partial refund of 0\.05/);
  });

  it("shows a refund the chain reports even before its log is read", () => {
    const v = deriveReceipt(base({ status: "PartiallyRefunded", order: { ...base().order, refunded: 10_000n } }));
    expect(v.items.some((i) => i.id === "refund-pending")).toBe(true);
  });

  it("never goes below zero remaining", () => {
    expect(deriveReceipt(base({ now: 99_999 })).remaining).toBe(0);
  });

  it("names refund reasons", () => {
    expect(refundReason(1)).toBe("Item was defective");
    expect(refundReason(99)).toBe("Other reason");
  });
});
