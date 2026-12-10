import { NextResponse } from "next/server";
import { createPublicClient, http, isHex, parseEventLogs, recoverMessageAddress } from "viem";
import { auditLog } from "@/lib/audit";
import { defaultNetwork } from "@/lib/env";
import { reviewMessage, REQUEST_MAX_AGE_SECONDS } from "@/lib/refund-request";
import { clientIp, limiter } from "@/lib/relayer-server";
import { failClosed } from "@/lib/store-guard";
import { StoreUnavailable } from "@/lib/store";
import { isBytes32 } from "@/lib/reversa";
import { refundedEvent, reversaAbi } from "@/lib/reversa-abi";

/**
 * The owner closes an escalated refund request. This route only RECORDS the owner's decision in the log. It never sends money.
 *  - approve: the owner already sent Reversa.refund from their own wallet. We check that transaction on chain (it succeeded, it is
 *    the owner's, it went to our contract and carries a Refunded event for this order) and then mark the request approved.
 *  - decline: the owner signs "Reversa review ... decline"; we check the signature recovers to Reversa.owner().
 * The log is in the shared store (Upstash Redis on Vercel). If it is unavailable the decision is not recorded and a 503 says so; the
 * refund itself is on chain either way.
 */
export const runtime = "nodejs";
export const maxDuration = 30;

const fail = (error: string, status = 400) => NextResponse.json({ error }, { status });

export const POST = failClosed(async (req: Request) => {
  if (await limiter.limited(`review-ip:${clientIp(req)}`, 20)) return fail("Too many requests.", 429);
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return fail("Invalid request.");
  }
  const net = defaultNetwork;
  const reversa = net.reversa;
  if (!reversa) return fail("Not configured.", 503);
  if (!isBytes32(body.orderKey)) return fail("Malformed request.");
  const orderKey = body.orderKey.toLowerCase() as `0x${string}`;
  const client = createPublicClient({ chain: net.chain, transport: http() });

  try {
    const owner = await client.readContract({ address: reversa, abi: reversaAbi, functionName: "owner" });
    const order = await client.readContract({ address: reversa, abi: reversaAbi, functionName: "orderOf", args: [orderKey] });
    if (/^0x0{40}$/.test(order.payer)) return fail("We can't find that order.", 404);

    if (body.action === "decline") {
      const ts = body.ts;
      if (typeof ts !== "number" || !Number.isInteger(ts) || Math.abs(Date.now() / 1000 - ts) > REQUEST_MAX_AGE_SECONDS || typeof body.signature !== "string" || !isHex(body.signature) || body.signature.length !== 132) {
        return fail("Sign with the owner wallet to decline.", 401);
      }
      const signer = await recoverMessageAddress({ message: reviewMessage({ orderKey, action: "decline", ts }), signature: body.signature });
      if (signer.toLowerCase() !== owner.toLowerCase()) return fail("Only the owner wallet can decline.", 403);
      const outcome = { decision: "denied" as const, engine: "owner" as const, message: "The shop owner reviewed your request and declined it." };
      await auditLog.record({ orderKey, payer: order.payer, reason: 0, note: "", engine: "owner", decision: "denied", message: outcome.message });
      await auditLog.resolve(orderKey, outcome);
      return NextResponse.json({ ok: true, decision: "denied" });
    }

    if (body.action === "approve") {
      if (typeof body.hash !== "string" || !isHex(body.hash) || body.hash.length !== 66) return fail("Malformed request.");
      const [tx, receipt] = await Promise.all([client.getTransaction({ hash: body.hash }), client.getTransactionReceipt({ hash: body.hash })]);
      if (receipt.status !== "success") return fail("That transaction did not succeed.", 409);
      if (tx.from.toLowerCase() !== owner.toLowerCase()) return fail("Only a refund sent by the owner wallet counts.", 403);
      if (!receipt.to || receipt.to.toLowerCase() !== reversa.toLowerCase()) return fail("That transaction was not sent to the Reversa contract.", 409);
      const log = parseEventLogs({ abi: [refundedEvent], logs: receipt.logs, args: { orderKey } })[0];
      if (!log) return fail("That transaction did not refund this order.", 409);
      const outcome = { decision: "approved" as const, engine: "owner" as const, message: "The shop owner reviewed your request and approved the refund.", amount: log.args.amount, hash: body.hash };
      await auditLog.record({ orderKey, payer: order.payer, reason: Number(log.args.reason), note: "", engine: "owner", decision: "approved", amount: log.args.amount?.toString(), message: outcome.message, hash: body.hash });
      await auditLog.resolve(orderKey, outcome);
      return NextResponse.json({ ok: true, decision: "approved" });
    }
    return fail("Malformed request.");
  } catch (e) {
    if (e instanceof StoreUnavailable) throw e;
    return fail("Could not verify that on the network. Try again in a moment.", 503);
  }
});
