import { describe, expect, it } from "vitest";
import { describeRequest } from "./refund-status";

describe("refund request status on the receipt", () => {
  it("approved is green", () => {
    expect(describeRequest("approved", "Approved. We are returning 0.05 tUSD8.")).toEqual({ tone: "good", title: "Refund approved", text: "Approved. We are returning 0.05 tUSD8.", retry: false });
  });

  it("escalated is amber, says 'Sent to the shop owner for review', and is never an error", () => {
    const v = describeRequest("escalated", "Sent to the shop owner for review. This refund of 0.25 tUSD8 is more than our assistant can send on its own.")!;
    expect(v.tone).toBe("warn");
    expect(v.title).toBe("Sent to the shop owner for review");
    expect(v.retry).toBe(false); // no form again: the request is pending
    expect(`${v.title} ${v.text}`).not.toMatch(/not approved|denied|declined|error/i);
  });

  it("does not repeat the title inside the sentence", () => {
    const v = describeRequest("escalated", "Sent to the shop owner for review. This refund of 0.25 tUSD8 is more than our assistant can send on its own.")!;
    expect(v.text).toBe("This refund of 0.25 tUSD8 is more than our assistant can send on its own.");
  });

  it("denied is red", () => {
    expect(describeRequest("denied", "We can only refund a change of mind on orders under 0.10 tUSD8.")).toMatchObject({ tone: "bad", title: "Refund not approved", retry: false });
  });

  it("a transient failure is red but lets the customer try again", () => {
    expect(describeRequest("blocked")).toMatchObject({ tone: "bad", retry: true });
  });

  it("shows nothing when there is no request yet, so the form is shown", () => {
    expect(describeRequest(null)).toBeNull();
    expect(describeRequest(undefined)).toBeNull();
  });

  it("falls back to a friendly sentence when the server sent none", () => {
    expect(describeRequest("escalated")!.text).toMatch(/waiting for the shop owner/);
    expect(describeRequest("approved")!.text.length).toBeGreaterThan(10);
  });

  it("the three outcomes use three different tones", () => {
    const tones = (["approved", "escalated", "denied"] as const).map((d) => describeRequest(d)!.tone);
    expect(new Set(tones).size).toBe(3);
  });
});
