import { describe, expect, it } from "vitest";
import { clock, money, receiptLabel, short } from "./format";

describe("format helpers", () => {
  it("formats money with at least two decimals", () => {
    expect(money(50_000n)).toBe("0.05");
    expect(money(100_000n)).toBe("0.10");
    expect(money(1_000_000n)).toBe("1.00");
    expect(money(199_000n)).toBe("0.199");
    expect(money(0n)).toBe("0.00");
  });
  it("formats a countdown", () => {
    expect(clock(300)).toBe("5:00");
    expect(clock(65)).toBe("1:05");
    expect(clock(-3)).toBe("0:00");
  });
  it("shortens ids", () => {
    expect(receiptLabel(`0x${"ab".repeat(32)}`)).toBe("#ABAB-ABAB");
    expect(short("0x1234567890abcdef")).toBe("0x1234…cdef");
    expect(short("0x12")).toBe("0x12");
  });
});
