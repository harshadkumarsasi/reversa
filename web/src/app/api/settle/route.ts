import { NextResponse } from "next/server";
import { BaseError, createPublicClient, createWalletClient, http, type Hex } from "viem";
import { defaultNetwork } from "@/lib/env";
import { explain, reversaErrorMessage } from "@/lib/errors";
import { parseSettleRequest, settleBlocker } from "@/lib/relay-guard";
import { failClosed } from "@/lib/store-guard";
import { StoreUnavailable } from "@/lib/store";
import { cap, clientIp, limiter, relayer, submissions } from "@/lib/relayer-server";
import { reversaAbi } from "@/lib/reversa-abi";

/**
 * "Release funds": the relayer submits Reversa.settle(orderKey) for orders whose hold window is over.
 * Anyone may call settle on the contract, so this route grants nothing new. It only pays the gas.
 *
 * Rails (same spirit as /api/relay): only Reversa.settle on our own contract, only for an order that is
 * already matured (checked against the chain's own clock), simulated first, a legacy transaction, rate limited
 * per IP and per order, counted in the same daily cap as payments, and idempotent per order.
 * The money always goes where the contract sends it (payout and fee recipient). This route chooses no address.
 *
 * Limits, the daily cap and the idempotency memory are in the shared store (lib/store.ts). If it is down, nothing is sent (503).
 */
export const runtime = "nodejs";
/** Seconds a serverless host may let this route run (it waits on the chain, and for /api/agent also on Claude). */
export const maxDuration = 30;

const PER_IP_PER_MINUTE = 10;
const PER_ORDER_PER_MINUTE = 3;
const UNCONFIRMED_TTL_MS = 3 * 60_000;

interface Result {
  orderKey: Hex;
  ok: boolean;
  status?: "submitted" | "pending" | "settled";
  hash?: Hex;
  existing?: boolean;
  error?: string;
}

const fail = (error: string, status = 400) => NextResponse.json({ error }, { status });

export async function GET() {
  return NextResponse.json({ enabled: Boolean(relayer() && defaultNetwork.reversa) });
}

export const POST = failClosed(async (req: Request) => {
  if (await limiter.limited(`settle-ip:${clientIp(req)}`, PER_IP_PER_MINUTE)) return fail("Too many requests. Wait a minute and try again.", 429);

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return fail("Invalid request.");
  }
  const parsed = parseSettleRequest(body);
  if (!parsed.ok) return fail(parsed.error);

  const net = defaultNetwork;
  const account = relayer();
  const reversa = net.reversa;
  if (!account || !reversa) return fail("Releasing funds isn't available right now.", 503);

  const transport = http();
  const client = createPublicClient({ chain: net.chain, transport });
  const results: Result[] = [];

  for (const orderKey of parsed.orderKeys) {
    if (await limiter.limited(`settle-order:${orderKey}`, PER_ORDER_PER_MINUTE)) {
      results.push({ orderKey, ok: false, error: "Too many attempts for this order. Wait a minute." });
      continue;
    }
    const key = `settle:${net.chain.id}:${orderKey}`;
    try {
      const [order, block] = await Promise.all([
        client.readContract({ address: reversa, abi: reversaAbi, functionName: "orderOf", args: [orderKey] }),
        client.getBlock(),
      ]);

      // Idempotency: already settled on chain, or already submitted by this process.
      if (order.settled) {
        results.push({ orderKey, ok: true, existing: true, status: "settled", hash: (await submissions.get(key))?.hash });
        continue;
      }
      const known = await submissions.get(key);
      if (known) {
        if (!known.hash) {
          results.push({ orderKey, ok: true, existing: true, status: "pending" });
          continue;
        }
        const receipt = await client.getTransactionReceipt({ hash: known.hash }).catch(() => null);
        if (receipt?.status === "reverted" || (!receipt && Date.now() - known.at > UNCONFIRMED_TTL_MS)) await submissions.release(key);
        else {
          results.push({ orderKey, ok: true, existing: true, status: "submitted", hash: known.hash });
          continue;
        }
      }

      const blocker = settleBlocker(order, block.timestamp);
      if (blocker) {
        results.push({ orderKey, ok: false, error: reversaErrorMessage(blocker) });
        continue;
      }
      if (!(await submissions.claim(key))) {
        results.push({ orderKey, ok: true, existing: true, status: "pending" });
        continue;
      }
      try {
        const call = { account, address: reversa, abi: reversaAbi, functionName: "settle", args: [orderKey] } as const;
        await client.simulateContract(call); // a failure here costs no gas
        // Reserve one transaction under the daily cap BEFORE sending (atomic). If the storage is down this throws and nothing is sent.
        if (!(await cap.tryRecord())) {
          await submissions.release(key);
          results.push({ orderKey, ok: false, error: "The relay has reached its daily limit. Try again tomorrow." });
          continue;
        }
        const wallet = createWalletClient({ account, chain: net.chain, transport });
        const hash = await wallet.writeContract({ ...call, type: "legacy" });
        await submissions.complete(key, hash);
        results.push({ orderKey, ok: true, existing: false, status: "submitted", hash });
      } catch (e) {
        await submissions.release(key).catch(() => undefined);
        throw e;
      }
    } catch (e) {
      if (e instanceof StoreUnavailable) throw e; // fail closed: handled by failClosed (503), nothing further is sent
      if (e instanceof BaseError && /insufficient funds/i.test(e.message)) {
        console.error("[settle] relayer wallet is out of gas", account.address);
        results.push({ orderKey, ok: false, error: "The relay is out of gas right now." });
      } else {
        results.push({ orderKey, ok: false, error: explain(e) });
      }
    }
  }
  return NextResponse.json({ results });
});
