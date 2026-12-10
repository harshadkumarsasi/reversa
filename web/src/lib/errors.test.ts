import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { BaseError, ContractFunctionRevertedError, UserRejectedRequestError } from "viem";
import { describe, expect, it } from "vitest";
import { describeRefundCode, explain, REFUND_CODE_ERRORS, refundCodeMessage, REVERSA_ERRORS, reversaErrorMessage } from "./errors";
import { reversaAbi } from "./reversa-abi";

// The contract source is the authority. These tests read it, so a new error or code in Reversa.sol fails here until it has a message.
const source = readFileSync(fileURLToPath(new URL("../../../contracts/src/Reversa.sol", import.meta.url)), "utf8");
const solidityErrors = [...source.matchAll(/^\s*error (\w+)\(/gm)].map((m) => m[1]);
const solidityCodes = [...source.matchAll(/uint8 public constant CODE_([A-Z_]+) = (\d+);/g)].map((m) => ({
  name: m[1]
    .toLowerCase()
    .split("_")
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(""),
  code: Number(m[2]),
}));

describe("Reversa error messages", () => {
  it("found the errors and codes in Reversa.sol", () => {
    expect(solidityErrors.length).toBe(19);
    expect(solidityCodes.length).toBe(12);
  });

  it("has a message for every custom error in Reversa.sol, and no extras", () => {
    expect(Object.keys(REVERSA_ERRORS).sort()).toEqual([...solidityErrors].sort());
  });

  it("has every custom error in the app's ABI, so reverts can be decoded", () => {
    const abiErrors = reversaAbi.filter((x) => x.type === "error").map((x) => x.name);
    expect(abiErrors.sort()).toEqual([...solidityErrors].sort());
  });

  it("has a non-empty, plain sentence for each error", () => {
    for (const [name, message] of Object.entries(REVERSA_ERRORS)) {
      expect(message, name).toMatch(/^[A-Z].*[.]$/);
      expect(message.length, name).toBeGreaterThan(15);
      // No developer jargon in front of customers.
      expect(message, name).not.toMatch(/revert|0x|selector|msg\.sender|calldata/i);
    }
  });
});

describe("previewRefund codes", () => {
  it("lists the same codes as the contract, in the same order", () => {
    for (const { name, code } of solidityCodes) expect(REFUND_CODE_ERRORS[code], `code ${code}`).toBe(name);
    expect(REFUND_CODE_ERRORS.length).toBe(13);
  });

  it("describes codes 0 to 12", () => {
    expect(describeRefundCode(0)).toMatchObject({ name: "OK", ok: true });
    for (let code = 1; code <= 12; code++) {
      const info = describeRefundCode(code);
      expect(info.ok).toBe(false);
      expect(info.name).toBe(REFUND_CODE_ERRORS[code]);
      expect(info.message).toBe(REVERSA_ERRORS[info.name]);
    }
  });

  it("gives a safe message for a code it does not know", () => {
    expect(describeRefundCode(99).name).toBe("Unknown");
    expect(refundCodeMessage(99)).toMatch(/doesn't recognise/);
    expect(refundCodeMessage(-1)).toMatch(/doesn't recognise/);
  });
});

describe("explain()", () => {
  const reverted = (errorName: string, reason?: string) => {
    const e = new ContractFunctionRevertedError({ abi: reversaAbi, functionName: "pay", data: undefined, message: reason });
    Object.assign(e, { data: { errorName, args: [], abiItem: undefined }, reason });
    return new BaseError("call failed", { cause: e });
  };

  it("maps a Reversa revert to its message", () => {
    expect(explain(reverted("AlreadyPaid"))).toBe(REVERSA_ERRORS.AlreadyPaid);
    expect(explain(reverted("HoldWindowClosed"))).toBe(REVERSA_ERRORS.HoldWindowClosed);
  });

  it("maps token revert strings", () => {
    expect(explain(reverted("Error", "FiatTokenV2: authorization is expired"))).toMatch(/expired/);
    expect(explain(reverted("Error", "FiatTokenV2_2: invalid signature"))).toMatch(/signature doesn't match/);
    expect(explain(reverted("Error", "ERC20: transfer amount exceeds balance"))).toMatch(/Not enough tUSD8/);
    expect(explain(reverted("Error", "Blacklistable: account is blacklisted"))).toMatch(/blocked/);
  });

  it("explains a cancelled wallet request", () => {
    expect(explain(new BaseError("x", { cause: new UserRejectedRequestError(new Error("no")) }))).toMatch(/cancelled/);
  });

  it("falls back safely", () => {
    expect(explain(undefined)).toBe("Something went wrong. Try again.");
    expect(explain(new Error("plain"))).toBe("plain");
    expect(explain("already a sentence")).toBe("already a sentence");
  });

  it("looks messages up by own property only", () => {
    expect(reversaErrorMessage("toString")).toBeUndefined();
    expect(reversaErrorMessage("__proto__")).toBeUndefined();
    expect(reversaErrorMessage(undefined)).toBeUndefined();
  });
});
