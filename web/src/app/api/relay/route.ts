import { NextResponse } from "next/server";
import { BaseError, createPublicClient, createWalletClient, http } from "viem";
import { defaultNetwork } from "@/lib/env";
import { explain } from "@/lib/errors";
import { parseRelayRequest } from "@/lib/relay-guard";
import { failClosed } from "@/lib/store-guard";
import { StoreUnavailable } from "@/lib/store";
import { cap, clientIp, limiter, relayer, submissions } from "@/lib/relayer-server";
import { computeOrderKey } from "@/lib/reversa";
import { reversaAbi } from "@/lib/reversa-abi";

/**
 * The relayer behind gasless checkout. The customer only signs. This route submits
 * Reversa.payWithAuthorization and pays the gas from RELAYER_PRIVATE_KEY.
 *
 * Anyone on the internet can call this route, and every transaction it sends costs the shop gas.
 * The rails, in the order they run (the rules themselves are in lib/relay-guard.ts):
 *  1. Only Reversa.payWithAuthorization on our own contract. Nothing else is ever submitted.
 *  2. Only the price the server's list sets for that item. Other amounts are refused.
 *  3. Signature window at most 10 minutes. Per-IP and per-payer rate limits. A daily cap.
 *  4. Idempotent: the same order twice returns the first result and never a second transaction.
 *  5. Simulated first, so a bad or expired signature costs nothing.
 *  6. Legacy (type 0) transaction.
 *  7. Refuses to run with one of anvil's public keys on a real network.
 *
 * SHARED STATE: the rate limits, the daily cap and the idempotency memory are in the shared store (lib/store.ts: Upstash Redis on
 * Vercel), so they hold across instances and cold starts. They are recorded BEFORE anything is sent; if the storage is down the route
 * answers 503 and sends nothing (fail closed). The chain also blocks double payment (an order key can only be paid once) and a
 * simulation runs before every send. See docs/RELAYER.md.
 */
export const runtime = "nodejs";
/** Seconds a serverless host may let this route run (it waits on the chain, and for /api/agent also on Claude). */
export const maxDuration = 30;

const PER_IP_PER_MINUTE = 10;
const PER_PAYER_PER_MINUTE = 3;
/** A sent transaction that never shows up on chain is forgotten after this long, so a retry can go through. */
const UNCONFIRMED_TTL_MS = 3 * 60_000;

const fail = (error: string, status = 400) => NextResponse.json({ error }, { status });

/** GET /api/relay tells the checkout whether gasless mode is available. */
export async function GET() {
  return NextResponse.json({ enabled: Boolean(relayer() && defaultNetwork.reversa) });
}

export const POST = failClosed(async (req: Request) => {
  if (await limiter.limited(`ip:${clientIp(req)}`, PER_IP_PER_MINUTE)) return fail("Too many requests. Wait a minute and try again.", 429);

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return fail("Invalid request.");
  }

  const net = defaultNetwork;
  const parsed = parseRelayRequest(body, net.chain.id, Math.floor(Date.now() / 1000));
  if (!parsed.ok) return fail(parsed.error, parsed.status);
  const r = parsed.request;

  if (await limiter.limited(`payer:${r.payer.toLowerCase()}`, PER_PAYER_PER_MINUTE)) return fail("Too many payments from this wallet. Wait a minute and try again.", 429);

  const account = relayer();
  const reversa = net.reversa;
  if (!account || !reversa) return fail("Gasless payment isn't available right now. Use the standard method.", 503);

  const orderKey = computeOrderKey(r.payer, r.orderId);
  const key = `${net.chain.id}:${orderKey}`;
  const transport = http();
  const client = createPublicClient({ chain: net.chain, transport });

  try {
    // Idempotency 1: this process already handled the order. Return what it did.
    const known = await submissions.get(key);
    if (known) {
      if (!known.hash) return NextResponse.json({ orderKey, existing: true, status: "pending" }, { status: 202 });
      const order = await client.readContract({ address: reversa, abi: reversaAbi, functionName: "orderOf", args: [orderKey] });
      if (order.payer !== "0x0000000000000000000000000000000000000000") return NextResponse.json({ hash: known.hash, orderKey, existing: true, status: "onchain" });
      const receipt = await client.getTransactionReceipt({ hash: known.hash }).catch(() => null);
      const stale = Date.now() - known.at > UNCONFIRMED_TTL_MS;
      if (receipt?.status === "reverted" || (!receipt && stale)) await submissions.release(key);
      else return NextResponse.json({ hash: known.hash, orderKey, existing: true, status: "submitted" });
    }

    // Idempotency 2: the order is already on chain (for example after a restart that lost our memory).
    const order = await client.readContract({ address: reversa, abi: reversaAbi, functionName: "orderOf", args: [orderKey] });
    if (order.payer !== "0x0000000000000000000000000000000000000000") return NextResponse.json({ orderKey, existing: true, status: "onchain" });

    if (!(await submissions.claim(key))) return NextResponse.json({ orderKey, existing: true, status: "pending" }, { status: 202 });
    try {
      const call = {
        account,
        address: reversa,
        abi: reversaAbi,
        functionName: "payWithAuthorization",
        args: [r.orderId, r.payer, r.amount, r.validAfter, r.validBefore, r.v, r.r, r.s],
      } as const;
      // Simulate first: a bad, expired or replayed signature fails here and costs nothing.
      await client.simulateContract(call);
      // Reserve one transaction under the daily cap BEFORE sending (atomic). If the storage is down this throws and nothing is sent.
      if (!(await cap.tryRecord())) {
        await submissions.release(key);
        return fail("The payment relay has reached its daily limit. Use the standard method.", 503);
      }
      const wallet = createWalletClient({ account, chain: net.chain, transport });
      const hash = await wallet.writeContract({ ...call, type: "legacy" });
      await submissions.complete(key, hash);
      return NextResponse.json({ hash, orderKey, existing: false, status: "submitted" });
    } catch (e) {
      await submissions.release(key).catch(() => undefined);
      throw e;
    }
  } catch (e) {
    if (e instanceof StoreUnavailable) throw e;
    // "Insufficient funds" here means the RELAYER is out of gas, not the customer.
    if (e instanceof BaseError && /insufficient funds/i.test(e.message)) {
      console.error("[relay] relayer wallet is out of gas", account.address);
      return fail("The payment relay is out of gas. Use the standard method for now.", 503);
    }
    return fail(explain(e));
  }
});
