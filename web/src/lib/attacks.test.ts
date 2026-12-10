import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ATTACKS, buildScenarios, hasFunds, hasRecipient, judge, parseEvidence, PIN_PRICE_UNITS, roleOf, signatureOf, type OrderState } from "./attacks";
import { describeRefundCode, REFUND_CODE_ERRORS } from "./errors";
import type { LedgerOrder } from "./ledger";
import { reversaAbi } from "./reversa-abi";

const AGENT = "0xd0B6F74D8D9d0FB1C055C899B4c60404E7cE1451";
const STRANGER = "0x000000000000000000000000000000000000dEaD";
const mk = (n: number, amount: bigint, status: LedgerOrder["status"], refunded = 0n): LedgerOrder => ({
  orderKey: `0x${String(n).padStart(64, "0")}`,
  orderId: `0x${String(n + 100).padStart(64, "0")}`,
  payer: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
  amount,
  refunded,
  status,
  paidTx: `0x${"a".repeat(64)}`,
  paidBlock: BigInt(n),
  refunds: [],
});
const NOW = 5000;
const orders: OrderState[] = [
  { order: mk(1, 250_000n, "Held"), releaseAt: 9000n }, // live, above the cap
  { order: mk(2, 50_000n, "Held"), releaseAt: 4000n }, // matured
  { order: mk(3, 100_000n, "Settled") },
  { order: mk(4, 100_000n, "Refunded", 100_000n) },
];
const input = { orders, chainNow: NOW, agent: AGENT as `0x${string}`, stranger: STRANGER as `0x${string}`, perRefundMax: 200_000n };

describe("attack scenarios from real orders", () => {
  const sc = buildScenarios(input);
  const by = (id: string) => sc.find((s) => s.spec.id === id)!;

  it("has the six checks, each with a distinct plain-language attack", () => {
    expect(ATTACKS.map((a) => a.id)).toEqual(["stranger", "above-cap", "above-paid", "after-window", "after-settle", "fully-refunded"]);
    expect(new Set(ATTACKS.map((a) => a.plain)).size).toBe(6);
  });

  it("classifies orders as live, matured, settled or refunded", () => {
    expect(orders.map((o) => roleOf(o, NOW))).toEqual(["live", "matured", "settled", "refunded"]);
  });

  it("uses the agent as caller except for the stranger check", () => {
    expect(by("stranger").caller).toBe(STRANGER);
    for (const id of ["above-cap", "above-paid", "after-window", "after-settle", "fully-refunded"]) expect(by(id).caller).toBe(AGENT);
  });

  it("picks an order in the state each attack needs", () => {
    expect(by("above-cap").order?.orderKey).toBe(orders[0].order.orderKey); // live and larger than the cap
    expect(by("after-window").order?.orderKey).toBe(orders[1].order.orderKey);
    expect(by("after-settle").order?.orderKey).toBe(orders[2].order.orderKey);
    expect(by("fully-refunded").order?.orderKey).toBe(orders[3].order.orderKey);
  });

  it("chooses the amounts that trigger each check", () => {
    expect(by("above-cap").amount).toBe(200_001n); // one unit above the per-refund cap
    expect(by("above-paid").amount).toBe(250_001n); // one unit above what was paid
    expect(by("after-window").amount).toBe(50_000n);
  });

  it("stranger, above the cap and more than paid use ONLY a live order", () => {
    for (const id of ["stranger", "above-cap", "above-paid"]) {
      const s = by(id);
      expect(s.needsLive).toBe(true);
      expect(s.role).toBe("live");
      expect(s.order?.orderKey).toBe(orders[0].order.orderKey);
    }
  });

  it("with no live order those three cards have no order, and no settled order is borrowed", () => {
    const none = buildScenarios({ ...input, orders: [orders[1], orders[2], orders[3]] }); // matured, settled, refunded
    for (const id of ["stranger", "above-cap", "above-paid"]) {
      const s = none.find((x) => x.spec.id === id)!;
      expect(s.order).toBeNull();
      expect(s.needsLive).toBe(true);
    }
  });

  it("the settled-order cards stay on settled and refunded orders, never a live one", () => {
    const onlyLive = buildScenarios({ ...input, orders: [orders[0]] });
    for (const id of ["after-window", "after-settle", "fully-refunded"]) {
      const s = onlyLive.find((x) => x.spec.id === id)!;
      expect(s.order).toBeNull();
      expect(s.needsLive).toBe(false);
    }
    expect(by("after-settle").role).toBe("settled");
    expect(by("fully-refunded").role).toBe("refunded");
    expect(by("after-window").role).toBe("matured");
  });

  it("after the window uses a matured order, then a settled one, then a refunded one", () => {
    expect(buildScenarios({ ...input, orders: [orders[2], orders[3]] }).find((x) => x.spec.id === "after-window")!.role).toBe("settled");
    expect(buildScenarios({ ...input, orders: [orders[3]] }).find((x) => x.spec.id === "after-window")!.role).toBe("refunded");
  });

  it("a live order smaller than the cap is still used for the cap card (the contract says which check fires)", () => {
    const small = buildScenarios({ ...input, orders: [{ order: mk(9, 50_000n, "Held"), releaseAt: 9000n }] });
    expect(small.find((x) => x.spec.id === "above-cap")!.order?.amount).toBe(50_000n);
  });

  it("says so (null order) when there are no real orders at all", () => {
    expect(buildScenarios({ ...input, orders: [] }).every((s) => s.order === null)).toBe(true);
  });

  it("offers the pin only to a wallet that can pay 0.05 tUSD8", () => {
    expect(hasFunds(50_000n)).toBe(true);
    expect(hasFunds(10_000_000n)).toBe(true);
    expect(hasFunds(49_999n)).toBe(false);
    expect(hasFunds(0n)).toBe(false);
    expect(hasFunds(undefined)).toBe(false);
    expect(PIN_PRICE_UNITS).toBe(50_000n);
  });

  it("every expected code is a real previewRefund code with a plain message", () => {
    for (const a of ATTACKS) {
      const info = describeRefundCode(a.expectedCode);
      expect(info.name).toBe(REFUND_CODE_ERRORS[a.expectedCode]);
      expect(info.ok).toBe(false);
    }
  });
});

describe("verdict", () => {
  const cap = ATTACKS.find((a) => a.id === "above-cap")!;
  it("any nonzero code is Blocked, zero is not", () => {
    expect(judge(10, cap).blocked).toBe(true);
    expect(judge(0, cap).blocked).toBe(false);
  });
  it("notes when an earlier check fired first", () => {
    expect(judge(10, cap).earlierCheck).toBe(false);
    expect(judge(6, cap).earlierCheck).toBe(true);
    expect(judge(0, cap).earlierCheck).toBe(false);
  });
});

describe("the refund function has no recipient", () => {
  const refund = reversaAbi.find((x) => x.type === "function" && x.name === "refund")!;
  it("takes (bytes32 orderKey, uint256 amount, uint8 reason) and no address", () => {
    expect(signatureOf(refund)).toBe("refund(bytes32 orderKey, uint256 amount, uint8 reason)");
    expect(hasRecipient(refund)).toBe(false);
    expect(hasRecipient({ inputs: [{ type: "address" }] })).toBe(true);
  });
  it("matches the compiled contract when its build output is present", () => {
    const path = fileURLToPath(new URL("../../../contracts/out/Reversa.sol/Reversa.json", import.meta.url));
    if (!existsSync(path)) return; // contracts/out is git-ignored; present after `make build`
    const compiled = (JSON.parse(readFileSync(path, "utf8")).abi as { type: string; name?: string; inputs?: { type: string; name: string }[] }[]).find((x) => x.type === "function" && x.name === "refund")!;
    expect(compiled.inputs!.map((i) => `${i.type} ${i.name}`)).toEqual(["bytes32 orderKey", "uint256 amount", "uint8 reason"]);
    expect(hasRecipient({ inputs: compiled.inputs! })).toBe(false);
  });
});

describe("recorded evidence file", () => {
  const H = `0x${"ab".repeat(32)}`;
  it("reads rows, from a list or from {attacks: []}", () => {
    const row = { id: "A1", attack: "x", tx: H, block: 5, status: "reverted", error: "PerRefundCapExceeded", explorer: "https://e/tx/" + H };
    expect(parseEvidence([row])).toHaveLength(1);
    expect(parseEvidence({ attacks: [row] })[0]).toMatchObject({ id: "A1", status: "reverted", error: "PerRefundCapExceeded" });
  });
  it("is empty (not an error) for a missing or malformed file", () => {
    expect(parseEvidence(undefined)).toEqual([]);
    expect(parseEvidence("nope")).toEqual([]);
    expect(parseEvidence([{ attack: "x", tx: "0x12" }, null, 5])).toEqual([]);
  });
});
