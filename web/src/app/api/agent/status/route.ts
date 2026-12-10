import { NextResponse } from "next/server";
import { auditLog } from "@/lib/audit";
import { clientIp, limiter } from "@/lib/relayer-server";
import { isBytes32 } from "@/lib/reversa";

/**
 * The state of a refund request for one order, for the receipt page, so "sent to the shop owner" survives a reload.
 * Public on purpose and small: only the decision and the customer-facing sentence. No note, no addresses.
 *
 * IN-MEMORY: this is read from the server's decision log, which is lost on a restart or cold start (docs/DEPLOY.md section 5).
 * After that the receipt simply shows the request form again; the order's real state always comes from the chain.
 */
export const runtime = "nodejs";

export async function GET(req: Request) {
  if (limiter.limited(`status-ip:${clientIp(req)}`, 60)) return NextResponse.json({ error: "Too many requests." }, { status: 429 });
  const key = new URL(req.url).searchParams.get("orderKey");
  if (!isBytes32(key)) return NextResponse.json({ error: "Malformed request." }, { status: 400 });
  return NextResponse.json(auditLog.status(key), { headers: { "Cache-Control": "no-store" } });
}
