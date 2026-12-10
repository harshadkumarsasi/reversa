import { NextResponse } from "next/server";
import { BaseError, createPublicClient, createWalletClient, http, isHex, type Hex } from "viem";
import { nonceManager, privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { aevumFork, localAnvil } from "@aevum-kit/aevum";
import { defaultNetwork } from "@/lib/env";
import { explain } from "@/lib/errors";
import { DailyCap, parseRelayRequest, RateLimiter, relayerKeyProblem, Submissions } from "@/lib/relay-guard";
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
 * IN-MEMORY LIMITATION: the rate limits, the daily cap and the idempotency memory live in this
 * process. On serverless every instance has its own copy and loses it on a cold start. The chain
 * itself still blocks double payment (an order key can only be paid once), and a simulation runs
 * before every send, but the limits are weaker. See docs/RELAYER.md before deploying.
 */
export const runtime = "nodejs";

const PER_IP_PER_MINUTE = 10;
const PER_PAYER_PER_MINUTE = 3;
const dailyLimit = Number.parseInt(process.env.RELAYER_DAILY_TX_LIMIT ?? "", 10);
const DAILY_TX_LIMIT = Number.isFinite(dailyLimit) && dailyLimit > 0 ? dailyLimit : 100;
/** A sent transaction that never shows up on chain is forgotten after this long, so a retry can go through. */
const UNCONFIRMED_TTL_MS = 3 * 60_000;
const LOCAL_CHAINS = [localAnvil.id, aevumFork.id];

const limiter = new RateLimiter();
const cap = new DailyCap(DAILY_TX_LIMIT);
const submissions = new Submissions();

// One account for the whole process, so viem's nonce manager can hand out nonces to concurrent requests.
let cachedAccount: PrivateKeyAccount | null | undefined;
function relayer(): PrivateKeyAccount | undefined {
  if (cachedAccount !== undefined) return cachedAccount ?? undefined;
  const raw = process.env.RELAYER_PRIVATE_KEY?.trim();
  const key = (raw?.startsWith("0x") ? raw : `0x${raw ?? ""}`) as Hex;
  cachedAccount = raw && isHex(key) && key.length === 66 ? privateKeyToAccount(key, { nonceManager }) : null;
  if (cachedAccount) {
    const problem = relayerKeyProblem(cachedAccount.address, defaultNetwork.chain.id, LOCAL_CHAINS);
    if (problem) {
      console.error(`[relay] ${problem}`);
      cachedAccount = null;
    }
  }
  return cachedAccount ?? undefined;
}

/**
 * The caller's IP. Clients can write any X-Forwarded-For they like, so never trust its first entry.
 * Set TRUSTED_IP_HEADER to the header your host sets itself. Otherwise this uses the entry your own proxy appended last.
 */
function clientIp(req: Request): string {
  const trusted = process.env.TRUSTED_IP_HEADER?.trim().toLowerCase();
  if (trusted) return req.headers.get(trusted)?.split(",")[0]?.trim() || "unknown";
  const xff = req.headers.get("x-forwarded-for");
  if (xff) return xff.split(",").at(-1)?.trim() || "unknown";
  return req.headers.get("x-real-ip")?.trim() || "unknown";
}

const fail = (error: string, status = 400) => NextResponse.json({ error }, { status });

/** GET /api/relay tells the checkout whether gasless mode is available. */
export async function GET() {
  return NextResponse.json({ enabled: Boolean(relayer() && defaultNetwork.reversa) });
}

export async function POST(req: Request) {
  if (limiter.limited(`ip:${clientIp(req)}`, PER_IP_PER_MINUTE)) return fail("Too many requests. Wait a minute and try again.", 429);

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

  if (limiter.limited(`payer:${r.payer.toLowerCase()}`, PER_PAYER_PER_MINUTE)) return fail("Too many payments from this wallet. Wait a minute and try again.", 429);

  const account = relayer();
  const reversa = net.reversa;
  if (!account || !reversa) return fail("Gasless payment isn't available right now. Use the standard method.", 503);

  const orderKey = computeOrderKey(r.payer, r.orderId);
  const key = `${net.chain.id}:${orderKey}`;
  const transport = http();
  const client = createPublicClient({ chain: net.chain, transport });

  try {
    // Idempotency 1: this process already handled the order. Return what it did.
    const known = submissions.get(key);
    if (known) {
      if (!known.hash) return NextResponse.json({ orderKey, existing: true, status: "pending" }, { status: 202 });
      const order = await client.readContract({ address: reversa, abi: reversaAbi, functionName: "orderOf", args: [orderKey] });
      if (order.payer !== "0x0000000000000000000000000000000000000000") return NextResponse.json({ hash: known.hash, orderKey, existing: true, status: "onchain" });
      const receipt = await client.getTransactionReceipt({ hash: known.hash }).catch(() => null);
      const stale = Date.now() - known.at > UNCONFIRMED_TTL_MS;
      if (receipt?.status === "reverted" || (!receipt && stale)) submissions.release(key);
      else return NextResponse.json({ hash: known.hash, orderKey, existing: true, status: "submitted" });
    }

    // Idempotency 2: the order is already on chain (for example after a restart that lost our memory).
    const order = await client.readContract({ address: reversa, abi: reversaAbi, functionName: "orderOf", args: [orderKey] });
    if (order.payer !== "0x0000000000000000000000000000000000000000") return NextResponse.json({ orderKey, existing: true, status: "onchain" });

    if (!submissions.claim(key)) return NextResponse.json({ orderKey, existing: true, status: "pending" }, { status: 202 });
    try {
      if (cap.reached()) {
        submissions.release(key);
        return fail("The payment relay has reached its daily limit. Use the standard method.", 503);
      }

      const call = {
        account,
        address: reversa,
        abi: reversaAbi,
        functionName: "payWithAuthorization",
        args: [r.orderId, r.payer, r.amount, r.validAfter, r.validBefore, r.v, r.r, r.s],
      } as const;
      // Simulate first: a bad, expired or replayed signature fails here and costs nothing.
      await client.simulateContract(call);
      const wallet = createWalletClient({ account, chain: net.chain, transport });
      const hash = await wallet.writeContract({ ...call, type: "legacy" });
      cap.record();
      submissions.complete(key, hash);
      return NextResponse.json({ hash, orderKey, existing: false, status: "submitted" });
    } catch (e) {
      submissions.release(key);
      throw e;
    }
  } catch (e) {
    // "Insufficient funds" here means the RELAYER is out of gas, not the customer.
    if (e instanceof BaseError && /insufficient funds/i.test(e.message)) {
      console.error("[relay] relayer wallet is out of gas", account.address);
      return fail("The payment relay is out of gas. Use the standard method for now.", 503);
    }
    return fail(explain(e));
  }
}
