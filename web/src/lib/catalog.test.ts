import { describe, expect, it } from "vitest";
import { amountMatchesPrice, PRODUCTS, priceUnits, productBySku } from "./catalog";

describe("price list", () => {
  it("has the three agreed items and prices", () => {
    expect(PRODUCTS.map((p) => p.price)).toEqual(["0.05", "0.10", "0.25"]);
    expect(PRODUCTS.map((p) => priceUnits(p.sku))).toEqual([50_000n, 100_000n, 250_000n]);
  });

  it("has unique skus", () => {
    expect(new Set(PRODUCTS.map((p) => p.sku)).size).toBe(PRODUCTS.length);
  });

  it("accepts only the exact price for a sku", () => {
    expect(amountMatchesPrice("enamel-pin", 100_000n)).toBe(true);
    expect(amountMatchesPrice("enamel-pin", 99_999n)).toBe(false);
    expect(amountMatchesPrice("enamel-pin", 100_001n)).toBe(false);
    expect(amountMatchesPrice("enamel-pin", 0n)).toBe(false);
    // The price of another item is not accepted for this one.
    expect(amountMatchesPrice("enamel-pin", 50_000n)).toBe(false);
    expect(amountMatchesPrice("canvas-tote", 100_000n)).toBe(false);
  });

  it("refuses unknown or non-string skus", () => {
    expect(productBySku("gold-bar")).toBeUndefined();
    expect(productBySku(undefined)).toBeUndefined();
    expect(productBySku({ toString: () => "enamel-pin" })).toBeUndefined();
    expect(priceUnits("__proto__")).toBeUndefined();
    expect(amountMatchesPrice("constructor", 0n)).toBe(false);
  });
});
