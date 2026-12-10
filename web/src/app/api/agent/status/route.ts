import { NextResponse } from "next/server";
import { auditLog } from "@/lib/audit";
import { clientIp, limiter } from "@/lib/relayer-server";
import { isBytes32 } from "@/lib/reversa";
import { StoreUnavailable } from "@/lib/store";

/**
 * The state of a refund request for one order, for the receipt page, so "sent to the shop owner" survives a reload.
 * Public on purpose and small: only the decision and the customer-facing sentence. No note, no addresses.
 *
 * Read from the shared decision log (Upstash Redis on Vercel), so it is the same on every instance and survives cold starts.
 * The order's real state always comes from the chain.
 */
export const runtime = "nodejs";

export async function GET(req: Request) {
  const key = new URL(req.url).searchParams.get("orderKey");
  if (!isBytes32(key)) return NextResponse.json({ error: "Malformed request." }, { status: 400 });
  // Read-only view: if the shared storage is down, fail OPEN (say "no request recorded" and flag it) instead of breaking the receipt page.
  // Anything that could move money stays closed: /api/agent itself refuses with a 503 while the storage is down.
  try {
    if (await limiter.limited(`status-ip:${clientIp(req)}`, 60)) return NextResponse.json({ error: "Too many requests." }, { status: 429 });
    return NextResponse.json(await auditLog.status(key), { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    if (!(e instanceof StoreUnavailable)) throw e;
    return NextResponse.json({ decision: null, message: "", unavailable: true }, { headers: { "Cache-Control": "no-store" } });
  }
}
