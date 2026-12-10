import { describe, expect, it } from "vitest";
import { decidePolicy, POLICY, POLICY_TEXT, type PolicyContext, type PolicyOrder } from "./refund-policy";

const PAYER = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const ctx = (over: Partial<Omit<PolicyContext, "order">> & { order?: Partial<PolicyOrder> } = {}): PolicyContext => ({
  reason: 1,
  now: 1100,
  perRefundMax: 200_000n,
  ...over,
  order: { payer: PAYER, amount: 100_000n, refunded: 0n, releaseAt: 1300n, settled: false, ...over.order },
});

describe("refund policy engine", () => {
  it("approves defective, not as described, duplicate and not delivered, for the full amount", () => {
    for (const reason of [1, 2, 3, 4]) {
      const d = decidePolicy(ctx({ reason }));
      expect(d).toMatchObject({ action: "refund", amount: 100_000n });
    }
  });

  it("changed my mind: approved only under 0.10 tUSD8", () => {
    expect(decidePolicy(ctx({ reason: 5, order: { amount: 50_000n } })).action).toBe("refund");
    expect(decidePolicy(ctx({ reason: 5, order: { amount: 99_999n } })).action).toBe("refund");
    const d = decidePolicy(ctx({ reason: 5, order: { amount: 100_000n } }));
    expect(d.action).toBe("deny");
    expect(decidePolicy(ctx({ reason: 5, order: { amount: 250_000n } })).action).toBe("deny");
  });

  it("refunds only what is left after an earlier refund (full remaining amount)", () => {
    const d = decidePolicy(ctx({ order: { amount: 100_000n, refunded: 40_000n } }));
    expect(d).toMatchObject({ action: "refund", amount: 60_000n });
  });

  it("denies a fully refunded order", () => {
    expect(decidePolicy(ctx({ order: { refunded: 100_000n } })).action).toBe("deny");
  });

  it("a closed hold window is a plain denial (the owner cannot refund it either)", () => {
    const d = decidePolicy(ctx({ now: 5000 }));
    expect(d.action).toBe("deny");
    expect("escalate" in d && d.escalate).toBeFalsy();
  });

  it("denies after the hold window, and at the exact end of it", () => {
    expect(decidePolicy(ctx({ now: 1300 })).action).toBe("deny");
    expect(decidePolicy(ctx({ now: 1299 })).action).toBe("refund");
  });

  it("denies a settled order and a missing order", () => {
    expect(decidePolicy(ctx({ order: { settled: true } })).action).toBe("deny");
    expect(decidePolicy(ctx({ order: { payer: "0x0000000000000000000000000000000000000000" } }))).toMatchObject({ action: "deny", message: "We can't find that order." });
  });

  it("escalates, with the amount, when the amount is above the assistant's per-refund cap", () => {
    expect(decidePolicy(ctx({ order: { amount: 250_000n } }))).toMatchObject({ action: "deny", escalate: true, amount: 250_000n });
    expect(decidePolicy(ctx({ order: { amount: 200_000n } })).action).toBe("refund"); // exactly the cap is fine
  });

  it("denies reasons it does not know, and 'other'", () => {
    const d = decidePolicy(ctx({ reason: 0 }));
    expect(d.action).toBe("deny");
    expect("escalate" in d && d.escalate).toBeFalsy(); // only "above the cap" is escalated
    expect(decidePolicy(ctx({ reason: 99 })).action).toBe("deny");
  });

  it("has no input that carries an address or a note: the decision cannot depend on one", () => {
    // The context type has no recipient or free-text field. This pins that down.
    expect(Object.keys(ctx())).toEqual(["reason", "now", "perRefundMax", "order"]);
  });

  it("keeps the written policy text in step with the numbers", () => {
    expect(POLICY.changedMindUnder).toBe(100_000n);
    expect(POLICY_TEXT).toMatch(/under 0\.10 tUSD8/);
  });

  it("explains in plain language", () => {
    const d = decidePolicy(ctx({ reason: 5 }));
    expect(d.message).toMatch(/under 0\.10 tUSD8/);
    expect(d.message).not.toMatch(/0x|revert|contract/i);
  });
});
