import { describe, expect, it } from "vitest";
import { computeAuthNonce, computeOrderKey, isBytes32, MAX_SIGNATURE_SECONDS, SIGNATURE_SECONDS } from "./reversa";

// Expected values were read from the deployed contract on Aevum testnet (chain 44005):
//   cast call 0x33648b39DB3Ed349d05337aeFFD40866DDD0f80D "authNonce(address,bytes32)(bytes32)" <payer> <orderId>
//   cast call 0x33648b39DB3Ed349d05337aeFFD40866DDD0f80D "orderKeyOf(address,bytes32)(bytes32)"  <payer> <orderId>
const REVERSA = "0x33648b39DB3Ed349d05337aeFFD40866DDD0f80D";
const PAYER = "0xd0B6F74D8D9d0FB1C055C899B4c60404E7cE1451";
const ORDER_ID = `0x${"11".repeat(32)}` as const;

describe("nonce and order key", () => {
  it("computes Reversa.authNonce exactly as the contract does", () => {
    expect(computeAuthNonce(REVERSA, PAYER, ORDER_ID)).toBe("0x2b79c5f172a47448855f17d5e2ee1eff46c6c5e04f811ac1053227ecb37ace47");
  });

  it("computes Reversa.orderKeyOf exactly as the contract does", () => {
    expect(computeOrderKey(PAYER, ORDER_ID)).toBe("0x939f71b7efdee104bf8cfed742ee2fc686e8652f9e9df75144de7cd94f0f7aeb");
  });

  it("binds the nonce to the contract, the payer and the order", () => {
    const base = computeAuthNonce(REVERSA, PAYER, ORDER_ID);
    expect(computeAuthNonce("0x000000000000000000000000000000000000dEaD", PAYER, ORDER_ID)).not.toBe(base);
    expect(computeAuthNonce(REVERSA, "0x000000000000000000000000000000000000dEaD", ORDER_ID)).not.toBe(base);
    expect(computeAuthNonce(REVERSA, PAYER, `0x${"22".repeat(32)}`)).not.toBe(base);
  });

  it("does not depend on address letter case", () => {
    expect(computeAuthNonce(REVERSA.toLowerCase() as `0x${string}`, PAYER.toLowerCase() as `0x${string}`, ORDER_ID)).toBe(computeAuthNonce(REVERSA, PAYER, ORDER_ID));
  });
});

describe("helpers", () => {
  it("recognises bytes32 values", () => {
    expect(isBytes32(ORDER_ID)).toBe(true);
    expect(isBytes32("0x1234")).toBe(false);
    expect(isBytes32("not hex")).toBe(false);
    expect(isBytes32(undefined)).toBe(false);
  });

  it("signs for less than the relayer's 10 minute limit", () => {
    expect(MAX_SIGNATURE_SECONDS).toBe(600);
    expect(SIGNATURE_SECONDS).toBeLessThan(MAX_SIGNATURE_SECONDS);
  });
});
