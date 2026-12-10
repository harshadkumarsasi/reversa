import { describe, expect, it } from "vitest";
import { GAS_NOT_NEEDED, scoreChecks } from "./setup-score";

describe("setup score", () => {
  it("does not count a 'not needed' row as an item to fix", () => {
    // wallet ok, network ok, gas not needed, tUSD8 ok, contract ok
    expect(scoreChecks(["ok", "ok", "na", "ok", "ok"])).toEqual({ passed: 4, left: 0, total: 4 });
  });
  it("still counts real problems, and rows that cannot be checked yet", () => {
    expect(scoreChecks(["bad", "idle", "na", "idle", "idle"])).toEqual({ passed: 0, left: 4, total: 4 });
    expect(scoreChecks(["ok", "warn", "na"])).toEqual({ passed: 1, left: 1, total: 2 });
  });
  it("a not-needed row alone changes nothing", () => {
    expect(scoreChecks(["na"])).toEqual({ passed: 0, left: 0, total: 0 });
    expect(scoreChecks([])).toEqual({ passed: 0, left: 0, total: 0 });
  });
  it("says exactly what the Gas row should say", () => {
    expect(GAS_NOT_NEEDED).toBe("Not needed for checkout (payments are gasless). Only needed for the standard method.");
  });
});
