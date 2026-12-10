import { describe, expect, it } from "vitest";
import { buildLedger, computeKpis, csvCell, isMatured, isOwnerWallet, statusFromEvents, toCsv, type PaidLog, type RefundLog, type SettledLog } from "./ledger";

const P = (n: number, amount: bigint, block = BigInt(n)): PaidLog => ({ orderKey: `0x${String(n).padStart(64, "0")}`, orderId: `0x${String(n + 100).padStart(64, "0")}`, payer: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8", amount, hash: `0x${"a".repeat(63)}${n}`, block });
const R = (n: number, amount: bigint): RefundLog => ({ orderKey: P(n, 0n).orderKey, amount, reason: 1, by: "0xd0B6F74D8D9d0FB1C055C899B4c60404E7cE1451", hash: `0x${"b".repeat(63)}${n}`, block: 50n });
const S = (n: number, toMerchant: bigint, fee: bigint): SettledLog => ({ orderKey: P(n, 0n).orderKey, toMerchant, fee, hash: `0x${"c".repeat(63)}${n}`, block: 90n });

// 1: held 0.10   2: partly refunded 0.04 of 0.10   3: fully refunded 0.05   4: settled 0.10 after 0.04 refund
const paid = [P(1, 100_000n), P(2, 100_000n), P(3, 50_000n), P(4, 100_000n)];
const refunds = [R(2, 40_000n), R(3, 50_000n), R(4, 40_000n)];
const settles = [S(4, 59_700n, 300n)];

describe("ledger from events", () => {
  const orders = buildLedger(paid, refunds, settles);
  const by = (n: number) => orders.find((o) => o.orderKey === P(n, 0n).orderKey)!;

  it("derives statuses the way the contract's statusOf does", () => {
    expect(by(1).status).toBe("Held");
    expect(by(2).status).toBe("PartiallyRefunded");
    expect(by(3).status).toBe("Refunded");
    expect(by(4).status).toBe("Settled");
    expect(statusFromEvents(10n, 0n, false)).toBe("Held");
    expect(statusFromEvents(10n, 10n, true)).toBe("Settled");
  });

  it("lists newest first and ignores events for orders it never saw paid", () => {
    expect(orders.map((o) => o.orderKey)).toEqual([4, 3, 2, 1].map((n) => P(n, 0n).orderKey));
    expect(buildLedger([], refunds, settles)).toEqual([]);
  });

  it("computes gross, refunded, net pending, settled and fees", () => {
    expect(computeKpis(orders)).toEqual({ orders: 4, gross: 350_000n, refunded: 130_000n, pending: 160_000n, settled: 59_700n, fees: 300n });
  });

  it("net pending is what is still held: unsettled orders, paid minus refunded", () => {
    // order 1: 0.10, order 2: 0.06, order 3: 0 (fully refunded)
    expect(computeKpis(orders).pending).toBe(100_000n + 60_000n);
  });

  it("finds matured orders: still holding money and past the window", () => {
    expect(isMatured(by(1), 1000n, 1000)).toBe(true);
    expect(isMatured(by(1), 1000n, 999)).toBe(false);
    expect(isMatured(by(1), undefined, 5000)).toBe(false);
    expect(isMatured(by(2), 1000n, 2000)).toBe(true);
    expect(isMatured(by(3), 1000n, 2000)).toBe(false); // fully refunded
    expect(isMatured(by(4), 1000n, 2000)).toBe(false); // settled
  });
});

describe("owner-only controls", () => {
  const OWNER = "0xc72C940d8678053EE36e1844b1Df71A9c6041301";
  it("only the owner address gets write controls, whatever the letter case", () => {
    expect(isOwnerWallet(OWNER, OWNER)).toBe(true);
    expect(isOwnerWallet(OWNER.toLowerCase(), OWNER)).toBe(true);
    expect(isOwnerWallet("0x70997970C51812dc3A010C7d01b50e0d17dc79C8", OWNER)).toBe(false);
  });
  it("nobody is the owner while either side is unknown", () => {
    expect(isOwnerWallet(undefined, OWNER)).toBe(false);
    expect(isOwnerWallet(OWNER, undefined)).toBe(false);
    expect(isOwnerWallet(undefined, undefined)).toBe(false);
    expect(isOwnerWallet("", "")).toBe(false);
  });
});

describe("CSV export", () => {
  it("has a header and one row per order, built from the events", () => {
    const orders = buildLedger(paid, refunds, settles);
    const csv = toCsv(orders, new Map([[4n, 1_800_000_000]]));
    const lines = csv.trim().split("\r\n");
    expect(lines[0]).toBe("receipt_id,receipt_short,order_id,payer,paid_at_utc,status,paid,refunded,settled_to_merchant,fee,paid_tx,refund_txs,settle_tx");
    expect(lines).toHaveLength(5);
    expect(lines[1]).toContain("Settled,0.1,0.04,0.0597,0.0003");
    expect(lines[1]).toContain("2027-01-15T08:00:00.000Z");
  });
  it("escapes commas, quotes and newlines", () => {
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell("a\nb")).toBe('"a\nb"');
  });
  it("defuses spreadsheet formulas", () => {
    for (const evil of ["=HYPERLINK(\"x\")", "+1", "-1", "@SUM(A1)"]) expect(csvCell(evil).replace(/^"/, "")).toMatch(/^'/);
  });
});
