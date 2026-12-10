import { NextResponse } from "next/server";

// Temporary stub: the real relayer (item 2) replaces this file in the next commit.
export const runtime = "nodejs";

export async function GET() {
  return NextResponse.json({ enabled: false, relayer: null });
}

export async function POST() {
  return NextResponse.json({ error: "Gasless mode isn't available right now. Use the standard method." }, { status: 503 });
}
