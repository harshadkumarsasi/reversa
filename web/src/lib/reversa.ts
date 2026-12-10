import { encodeAbiParameters, isHex, keccak256, type Address, type Hex } from "viem";

/** orderKey = keccak256(abi.encode(payer, orderId)). Same as Reversa.orderKeyOf. */
export function computeOrderKey(payer: Address, orderId: Hex): Hex {
  return keccak256(encodeAbiParameters([{ type: "address" }, { type: "bytes32" }], [payer, orderId]));
}

/**
 * The EIP-3009 nonce a customer must sign: keccak256(abi.encode(reversa, payer, orderId)).
 * Same as Reversa.authNonce. The checkout reads the value from the chain; this local copy is
 * used by tests and to double-check what the chain returned.
 */
export function computeAuthNonce(reversa: Address, payer: Address, orderId: Hex): Hex {
  return keccak256(encodeAbiParameters([{ type: "address" }, { type: "address" }, { type: "bytes32" }], [reversa, payer, orderId]));
}

export const isBytes32 = (v: unknown): v is Hex => typeof v === "string" && isHex(v) && v.length === 66;

/** Longest signature window the relayer accepts (also what the checkout asks the wallet for, minus a margin). */
export const MAX_SIGNATURE_SECONDS = 600;
/** What the checkout actually signs: 9 minutes, so a slow or off-by-a-few-seconds clock never breaks the 10-minute rule. */
export const SIGNATURE_SECONDS = 540;
