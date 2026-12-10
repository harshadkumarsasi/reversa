import { NextResponse } from "next/server";
import { StoreUnavailable } from "./store";

export const UNAVAILABLE_MESSAGE = "This is temporarily unavailable. Nothing was sent. Please try again in a minute.";

/**
 * Wraps a route that MOVES MONEY (or records a decision about it). If the shared storage cannot be reached, the request is refused
 * with a clear message instead of going ahead without its guard: no payment, release or refund is sent unless its idempotency
 * key, cap and rate limit could be recorded first. Read-only views do the opposite and carry on (see the status and audit routes).
 */
export function failClosed(handler: (req: Request) => Promise<Response>): (req: Request) => Promise<Response> {
  return async (req) => {
    try {
      return await handler(req);
    } catch (e) {
      if (e instanceof StoreUnavailable) return NextResponse.json({ error: UNAVAILABLE_MESSAGE }, { status: 503 });
      throw e;
    }
  };
}
