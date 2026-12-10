import { isAddress, isHex, parseSignature, type Address, type Hex } from "viem";
import { isAnvilAccount } from "@aevum-kit/aevum";
import { amountMatchesPrice, productBySku } from "./catalog";
import { isBytes32, MAX_SIGNATURE_SECONDS } from "./reversa";

/**
 * The rules for the gasless relayer, kept free of network and framework code so they can be tested.
 * app/api/relay/route.ts is the thin layer that applies them and talks to the chain.
 *
 * The rate limits, the daily caps and the idempotency memory (lib/server-guards.ts) are kept in the shared store
 * (Upstash Redis on Vercel), so they hold across serverless instances and cold starts. See docs/RELAYER.md.
 */

/** A signature must still have at least this long to live, or it could expire before it is mined. */
export const MIN_SIGNATURE_REMAINING_SECONDS = 30;

export interface RelayRequest {
  sku: string;
  orderId: Hex;
  payer: Address;
  amount: bigint;
  validAfter: bigint;
  validBefore: bigint;
  signature: Hex;
  v: number;
  r: Hex;
  s: Hex;
}

export type Parsed = { ok: true; request: RelayRequest } | { ok: false; status: number; error: string };

const bad = (error: string, status = 400): Parsed => ({ ok: false, status, error });
const isUint = (v: unknown): v is string => typeof v === "string" && /^\d{1,78}$/.test(v);

/**
 * Checks a request body and returns the parsed request, or the first problem found.
 * `expectedChainId` is the one network the relayer serves. `nowSec` is the current unix time.
 */
export function parseRelayRequest(body: unknown, expectedChainId: number, nowSec: number): Parsed {
  if (!body || typeof body !== "object") return bad("Malformed payment request.");
  const b = body as Record<string, unknown>;

  if (b.chainId !== undefined && b.chainId !== null && Number(b.chainId) !== expectedChainId) return bad("This network isn't enabled in the app.");
  if (!productBySku(b.sku)) return bad("Unknown item.");
  if (!isBytes32(b.orderId)) return bad("Malformed payment request.");
  if (typeof b.payer !== "string" || !isAddress(b.payer, { strict: false }) || /^0x0{40}$/.test(b.payer)) return bad("Malformed payment request.");
  if (!isUint(b.amount) || !isUint(b.validAfter) || !isUint(b.validBefore)) return bad("Malformed payment request.");
  if (typeof b.signature !== "string" || !isHex(b.signature) || b.signature.length !== 132) return bad("Invalid signature.");

  const amount = BigInt(b.amount);
  const validAfter = BigInt(b.validAfter);
  const validBefore = BigInt(b.validBefore);
  const now = BigInt(nowSec);

  // The price comes from the server's list, never from the request.
  if (!amountMatchesPrice(b.sku, amount)) return bad("The amount doesn't match this item's price.");
  if (validAfter > now) return bad("This signature isn't valid yet. Check your device clock and sign again.");
  if (validBefore <= now + BigInt(MIN_SIGNATURE_REMAINING_SECONDS)) return bad("This signature is about to expire. Sign again.");
  if (validBefore > now + BigInt(MAX_SIGNATURE_SECONDS)) return bad("The signature window is too long (10 minutes at most).");

  let v: number, r: Hex, s: Hex;
  try {
    const sig = parseSignature(b.signature);
    r = sig.r;
    s = sig.s;
    v = sig.v !== undefined ? Number(sig.v) : 27 + (sig.yParity ?? 0);
  } catch {
    return bad("Invalid signature.");
  }
  if (v !== 27 && v !== 28) return bad("Invalid signature.");

  return {
    ok: true,
    request: {
      sku: b.sku as string,
      orderId: b.orderId,
      payer: b.payer as Address,
      amount,
      validAfter,
      validBefore,
      signature: b.signature,
      v,
      r,
      s,
    },
  };
}

/**
 * anvil's default keys are public. If the relayer key is one of them, bots could drain it at once.
 * Returns a reason when the relayer must be switched off, or undefined when it is fine.
 */
export function relayerKeyProblem(relayerAddress: Address, chainId: number, localChainIds: readonly number[]): string | undefined {
  if (isAnvilAccount(relayerAddress) && !localChainIds.includes(chainId)) return "RELAYER_PRIVATE_KEY is one of anvil's public keys. It is refused on a real network.";
  return undefined;
}

// ---------------------------------------------------------------------------
// Settle (release funds)
// ---------------------------------------------------------------------------

export const MAX_SETTLE_BATCH = 10;

/** Request body for /api/settle: one order key, or up to MAX_SETTLE_BATCH of them. */
export function parseSettleRequest(body: unknown): { ok: true; orderKeys: Hex[] } | { ok: false; error: string } {
  if (!body || typeof body !== "object") return { ok: false, error: "Malformed request." };
  const b = body as Record<string, unknown>;
  const list = Array.isArray(b.orderKeys) ? b.orderKeys : b.orderKey !== undefined ? [b.orderKey] : [];
  if (list.length === 0) return { ok: false, error: "Malformed request." };
  if (list.length > MAX_SETTLE_BATCH) return { ok: false, error: `At most ${MAX_SETTLE_BATCH} orders can be released at once.` };
  if (!list.every(isBytes32)) return { ok: false, error: "Malformed request." };
  return { ok: true, orderKeys: [...new Set(list.map((k) => (k as string).toLowerCase() as Hex))] };
}

export interface SettleOrder {
  payer: string;
  amount: bigint;
  refunded: bigint;
  releaseAt: bigint;
  settled: boolean;
}

/**
 * Whether `settle` would succeed right now, in the contract's own order of checks
 * (OrderNotFound, AlreadySettled, HoldWindowOpen, NothingToSettle). Returns the error name, or null if it can go ahead.
 * The relayer checks this before it simulates, so a wasted call costs nothing.
 */
export function settleBlocker(order: SettleOrder, chainNow: bigint): "OrderNotFound" | "AlreadySettled" | "HoldWindowOpen" | "NothingToSettle" | null {
  if (/^0x0{40}$/.test(order.payer)) return "OrderNotFound";
  if (order.settled) return "AlreadySettled";
  if (chainNow < order.releaseAt) return "HoldWindowOpen";
  if (order.amount - order.refunded === 0n) return "NothingToSettle";
  return null;
}
