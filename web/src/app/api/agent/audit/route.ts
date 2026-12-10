import { NextResponse } from "next/server";
import { createPublicClient, http, isHex, recoverMessageAddress } from "viem";
import { auditLog } from "@/lib/audit";
import { defaultNetwork } from "@/lib/env";
import { auditReadMessage, REQUEST_MAX_AGE_SECONDS } from "@/lib/refund-request";
import { clientIp, limiter } from "@/lib/relayer-server";
import { reversaAbi } from "@/lib/reversa-abi";
import { StoreUnavailable } from "@/lib/store";

/**
 * The decision log, for the owner only. The dashboard asks the owner wallet to sign "Reversa decision log + time";
 * this route checks the signature recovers to Reversa.owner() on chain. Customers' notes are in the log, so it is not public.
 */
export const runtime = "nodejs";

export async function GET(req: Request) {
  try {
    if (await limiter.limited(`audit-ip:${clientIp(req)}`, 20)) return NextResponse.json({ error: "Too many requests." }, { status: 429 });
  } catch (e) {
    if (!(e instanceof StoreUnavailable)) throw e; // read-only view: carry on without the rate limit rather than fail
  }
  const ts = Number(req.headers.get("x-audit-ts"));
  const signature = req.headers.get("x-audit-signature") ?? "";
  if (!Number.isInteger(ts) || Math.abs(Date.now() / 1000 - ts) > REQUEST_MAX_AGE_SECONDS || !isHex(signature) || signature.length !== 132) {
    return NextResponse.json({ error: "Sign in with the owner wallet to read the decision log." }, { status: 401 });
  }
  const reversa = defaultNetwork.reversa;
  if (!reversa) return NextResponse.json({ error: "Not configured." }, { status: 503 });
  try {
    const signer = await recoverMessageAddress({ message: auditReadMessage(ts), signature });
    const owner = await createPublicClient({ chain: defaultNetwork.chain, transport: http() }).readContract({ address: reversa, abi: reversaAbi, functionName: "owner" });
    if (signer.toLowerCase() !== owner.toLowerCase()) return NextResponse.json({ error: "Only the owner wallet can read the decision log." }, { status: 403 });
  } catch {
    return NextResponse.json({ error: "Could not verify the signature." }, { status: 401 });
  }
  try {
    return NextResponse.json({ entries: await auditLog.list() });
  } catch (e) {
    if (!(e instanceof StoreUnavailable)) throw e;
    // Read-only view: fail open with an empty log and say why, so the dashboard can show a clear message.
    return NextResponse.json({ entries: [], unavailable: true });
  }
}
