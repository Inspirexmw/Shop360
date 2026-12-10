import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";

import { db } from "@/db";
import { appState } from "@/db/schema";
import { currentUser } from "@/lib/auth";
import { STATE_ID } from "@/lib/state";

// Safety net for Realtime: a tiny version-only read. Push is the primary sync
// path; this catches the rare change event that Realtime does not deliver and
// gives the browser a cheap way to confirm it is still up to date.
export async function GET() {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Sign in required" }, { status: 401 });
  try {
    const rows = await db
      .select({ version: appState.version, updatedAt: appState.updatedAt })
      .from(appState)
      .where(eq(appState.id, STATE_ID))
      .limit(1);
    return NextResponse.json(
      {
        version: rows[0]?.version ?? 0,
        updatedAt: rows[0]?.updatedAt?.toISOString() ?? null,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (e) {
    console.error("GET /api/state/revision error:", e);
    return NextResponse.json({ error: "failed to read state revision" }, { status: 500 });
  }
}
