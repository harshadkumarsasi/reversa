import { describe, expect, it } from "vitest";
import { auditReadMessage, NOTE_MAX, parseRefundRequest, refundRequestMessage, REQUEST_REASONS, sanitizeNote } from "./refund-request";

const NOW = 1_800_000_000;
const KEY = `0x${"AB".repeat(32)}`;
const SIG = `0x${"11".repeat(64)}1b`;
const body = (over: Record<string, unknown> = {}) => ({ orderKey: KEY, reason: 1, note: "it broke", ts: NOW, signature: SIG, ...over });

describe("refund request", () => {
  it("offers exactly the five reasons, with codes 1 to 5", () => {
    expect(REQUEST_REASONS.map((r) => r.code)).toEqual([1, 2, 3, 4, 5]);
  });

  it("sanitises the note: printable text only, one line, at most 300 characters", () => {
    expect(sanitizeNote("a\u0000b‮c\n\n d")).toBe("abc d");
    expect(sanitizeNote("x".repeat(1000)).length).toBe(NOTE_MAX);
    expect(sanitizeNote(undefined)).toBe("");
    expect(sanitizeNote({ toString: () => "x" })).toBe("");
  });

  it("binds the order, reason, note and time into the signed message", () => {
    const base = { orderKey: KEY as `0x${string}`, reason: 1, note: "n", ts: NOW };
    const m = refundRequestMessage(base);
    expect(m).not.toBe(refundRequestMessage({ ...base, reason: 2 }));
    expect(m).not.toBe(refundRequestMessage({ ...base, note: "other" }));
    expect(m).not.toBe(refundRequestMessage({ ...base, ts: NOW + 1 }));
    expect(m).not.toBe(refundRequestMessage({ ...base, orderKey: `0x${"cd".repeat(32)}` }));
    expect(m).toBe(refundRequestMessage({ ...base, orderKey: KEY.toLowerCase() as `0x${string}` })); // case-insensitive key
  });

  it("builds a different message for reading the log", () => {
    expect(auditReadMessage(NOW)).toMatch(/^Reversa decision log/);
  });

  it("accepts a good request and returns the cleaned note", () => {
    const r = parseRefundRequest(body({ note: "  it \n broke  " }), NOW);
    expect(r.ok && r.request.note).toBe("it broke");
    expect(r.ok && r.request.orderKey).toBe(KEY.toLowerCase());
  });

  it("refuses bad input", () => {
    for (const bad of [body({ orderKey: "0x12" }), body({ reason: 0 }), body({ reason: 6 }), body({ reason: "1" }), body({ ts: "1" }), body({ signature: "0x12" }), body({ note: "x".repeat(2000) }), body({ note: 5 }), null, "x"]) {
      expect(parseRefundRequest(bad, NOW).ok, JSON.stringify(bad)).toBe(false);
    }
  });

  it("refuses an old or future-dated signature", () => {
    expect(parseRefundRequest(body({ ts: NOW - 301 }), NOW).ok).toBe(false);
    expect(parseRefundRequest(body({ ts: NOW + 301 }), NOW).ok).toBe(false);
    expect(parseRefundRequest(body({ ts: NOW - 299 }), NOW).ok).toBe(true);
  });
});
