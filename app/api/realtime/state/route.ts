import { NextResponse } from "next/server";

import { currentUser } from "@/lib/auth";
import { realtime, realtimeEnabled, stateRevisionQuery } from "@/lib/realtime";

// Hands the browser a short-lived sealed query for the state revision. The SQL
// is fixed on the server, and the session is checked before sealing, so the
// capability cannot be widened by the caller.
export async function POST(req: Request) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Sign in required" }, { status: 401 });
  if (!realtime || !realtimeEnabled) {
    return NextResponse.json({ error: "Live sync is not configured" }, { status: 503 });
  }

  // A page outlives its session. Renewals carry the user id the page loaded as;
  // if a different account signed in in this browser, refuse instead of
  // streaming the new account's data into the old page.
  let body: { userId?: unknown } = {};
  try {
    body = (await req.json()) as { userId?: unknown };
  } catch {
    // Empty body is fine for the first subscription.
  }
  if (body.userId !== undefined && body.userId !== user.id) {
    return NextResponse.json({ error: "Session changed" }, { status: 401 });
  }

  try {
    const sealed = await realtime.seal({ query: stateRevisionQuery() });
    return NextResponse.json(sealed, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    console.error("POST /api/realtime/state error:", e);
    return NextResponse.json({ error: "Could not open live sync" }, { status: 500 });
  }
}
