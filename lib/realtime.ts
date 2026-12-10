import "server-only";

import { createRealtime, rawSql } from "@neon/realtime/server";

import { STATE_ID } from "@/lib/state";

function parsedDatabaseUrl(): URL | null {
  try {
    return new URL(process.env.DATABASE_URL ?? "");
  } catch {
    return null;
  }
}

function databaseName(): string {
  try {
    return decodeURIComponent(parsedDatabaseUrl()?.pathname.slice(1) ?? "neondb");
  } catch {
    return "neondb";
  }
}

// Realtime capabilities are bound to a database name on the Neon branch. If
// DATABASE_URL is a local/other Postgres, opening one would fail against a
// different database — the version poll handles that case instead.
function databaseIsNeon(): boolean {
  const host = parsedDatabaseUrl()?.hostname.toLowerCase() ?? "";
  return host.includes("neon.tech") || host.includes("neondb");
}

// Realtime is opt-in: it is only available when the branch has Realtime enabled
// and DATABASE_URL points at that same Neon branch. Missing or invalid config
// means the app keeps working exactly as before (local writes, no live fan-out).
export function realtimeBrowserUrl(): string | null {
  // A NEXT_PUBLIC_ value is inlined at build time, so fall back to the server
  // variable that the page passes down as a prop. The URL is not a secret.
  return process.env.NEXT_PUBLIC_NEON_REALTIME_URL ?? process.env.NEON_REALTIME_URL ?? null;
}

function createIfConfigured() {
  if (!databaseIsNeon() || !process.env.NEON_REALTIME_SECRET || !realtimeBrowserUrl()) {
    return null;
  }
  try {
    return createRealtime({
      secret: process.env.NEON_REALTIME_SECRET,
      db: databaseName(),
      debugMode: process.env.NODE_ENV === "development",
    });
  } catch (e) {
    console.error("[realtime] could not initialise; live sync stays off:", e);
    return null;
  }
}

export const realtime = createIfConfigured();
export const realtimeEnabled = realtime !== null;

// A deliberately tiny live query. It watches the state row's version, not the
// business payload: a change notification is a few bytes, and the browser then
// loads the authoritative payload through the regular authenticated /api/state
// route. Client clocks are never used for ordering; `version` is authoritative.
export type StateRevisionRow = {
  id: string;
  version: number;
  updated_at: Date;
};

export function stateRevisionQuery() {
  return rawSql<StateRevisionRow>(
    `SELECT id, version, updated_at FROM app_state WHERE id = $1`,
    [STATE_ID],
  );
}
