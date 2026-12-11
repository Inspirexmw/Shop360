import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { appState } from "@/db/schema";
import { currentUser } from "@/lib/auth";
import { prepareAuditStateChange, recordAudit, writeAuditEntries } from "@/lib/audit";
import { findCashbookViolation } from "@/lib/cashbook-guard";
import { findInsufficientFunds } from "@/lib/ledger-guard";
import { getRoleDefinitions } from "@/lib/role-store";
import { stampSalesperson } from "@/lib/salesperson";
import { normalizeRole } from "@/lib/roles";
import { checkStatePolicy } from "@/lib/state-policy";
import { stampServerTimestamps } from "@/lib/state-timestamps";
import { STATE_ID } from "@/lib/state";
import { getAppBuild } from "@/lib/app-build";

export async function GET() {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Sign in required" }, { status: 401 });
  try {
    const row = await db
      .select({ payload: appState.payload, version: appState.version })
      .from(appState)
      .where(eq(appState.id, STATE_ID))
      .limit(1);
    if (!row.length) {
      return NextResponse.json({ payload: null, version: 0 });
    }
    return NextResponse.json({ payload: row[0].payload, version: row[0].version });
  } catch (e) {
    console.error("GET /api/state error:", e);
    return NextResponse.json({ error: "failed to load state" }, { status: 500 });
  }
}

export async function POST(req: Request) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Sign in required" }, { status: 401 });

  try {
    let body: { payload?: string; version?: number; intent?: string; build?: string };
    try {
      body = (await req.json()) as { payload?: string; version?: number; intent?: string; build?: string };
    } catch {
      return NextResponse.json({ error: "invalid JSON body" }, { status: 400 });
    }
    if (typeof body.payload !== "string") {
      return NextResponse.json({ error: "payload required" }, { status: 400 });
    }
    let parsedState: unknown;
    try {
      parsedState = JSON.parse(body.payload);
    } catch {
      return NextResponse.json({ error: "payload must be JSON" }, { status: 400 });
    }
    // The app state is a JSON object. Accepting null, arrays or primitives here
    // could replace a valid business state with an unusable payload.
    if (!parsedState || typeof parsedState !== "object" || Array.isArray(parsedState)) {
      return NextResponse.json(
        { error: "invalid_state_payload", message: "The saved business state must be a JSON object." },
        { status: 400 },
      );
    }
    const nextState = parsedState as Record<string, unknown>;

    // A tab loaded from an older deploy must reload before it can write.
    if (body.build !== getAppBuild()) {
      return NextResponse.json(
        { error: "app_updated", message: "Shop360 was updated. Reload to continue.", build: getAppBuild() },
        { status: 409 },
      );
    }

    const defs = await getRoleDefinitions();
    const role = normalizeRole(user.role, defs.map((d) => d.key));
    if (body.intent === "clear-transactions" && role !== "owner") {
      return NextResponse.json({ error: "Only an owner can clear all transactions" }, { status: 403 });
    }

    const existing = await db
      .select({ id: appState.id, version: appState.version, payload: appState.payload })
      .from(appState)
      .where(eq(appState.id, STATE_ID))
      .limit(1);

    // Permissions come from what the save changes, not from the client's intent label.
    // The stored payload is the baseline, so a crafted intent cannot widen access.
    let storedState: Record<string, unknown> | null = null;
    if (existing.length) {
      try {
        const parsed = JSON.parse(existing[0].payload) as unknown;
        storedState = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
      } catch {
        storedState = null;
      }
    }
    if (typeof body.version !== "number" || !Number.isInteger(body.version) || body.version < 0) {
      return NextResponse.json(
        { error: "state_version_required", message: "A valid loaded state version is required before saving." },
        { status: 400 },
      );
    }
    const clientVersion = body.version;
    const dbVersion = existing.length ? existing[0].version : 0;

    // Every write must be based on a successfully loaded server version.
    // Check this BEFORE deriving permissions: diffing a stale blob against newer
    // server state makes the other user's changes look like this user's edits,
    // which produces false "role cannot change" errors for limited roles.
    if (clientVersion !== dbVersion) {
      return NextResponse.json(
        {
          error: "state_conflict",
          message: "State was updated elsewhere. Reloading to reconcile.",
          version: dbVersion,
          payload: existing.length ? existing[0].payload : null,
        },
        { status: 409 },
      );
    }

    const policy = checkStatePolicy(role, storedState, nextState, defs);
    if (!policy.ok) {
      return NextResponse.json(
        {
          error: "forbidden_section",
          message: `Your role cannot change: ${policy.sections.join(", ")}.`,
          sections: policy.sections,
        },
        { status: 403 },
      );
    }

    // Clear all transactions is a dedicated owner-only bulk reset. It bypasses ledger
    // deletion/negative-balance guards only for this explicit operation; normal saves
    // continue to use both protections.
    const isTransactionReset = body.intent === "clear-transactions";
    if (isTransactionReset) {
      const cleared = ["sales", "payments", "refunds", "layaways", "orders", "receivings", "transfers", "activity", "cashbook", "accountTransfers", "recons"]
        .every((key) => Array.isArray(nextState[key]) && (nextState[key] as unknown[]).length === 0);
      const openingsZero = Array.isArray(nextState.accounts) && (nextState.accounts as Array<Record<string, unknown>>)
        .every((account) => Number(account.openingBalance) === 0 && !account.openingDate);
      if (!cleared || !openingsZero) {
        return NextResponse.json({ error: "invalid_transaction_reset", message: "The transaction reset payload is incomplete." }, { status: 400 });
      }
    }

    // Money guard: no account may end below zero by this save (Top Up is the only way to fix a shortfall).
    const funds = isTransactionReset ? null : findInsufficientFunds(existing.length ? existing[0].payload : null, nextState);
    if (funds) {
      return NextResponse.json(
        {
          error: "insufficient_funds",
          message: `Not enough money in ${funds.accountName || "this account"}. Top up the account first.`,
          accountId: funds.accountId,
          accountName: funds.accountName,
          balance: funds.balance,
          version: dbVersion,
        },
        { status: 422 },
      );
    }

    // Manual Cashbook rules: void and reversal limits, locks and history protection.
    const cashbookProblem = isTransactionReset ? null : findCashbookViolation(existing.length ? existing[0].payload : null, nextState);
    if (cashbookProblem) {
      return NextResponse.json(
        { error: "cashbook_rule", message: cashbookProblem, version: dbVersion },
        { status: 422 },
      );
    }

    // Salesperson: new sale rows record the signed-in operator; existing rows keep their snapshot.
    stampSalesperson(
      existing.length ? existing[0].payload : null,
      nextState,
      { id: user.id, name: user.name, username: user.username, email: user.email },
    );

    // Stock and activity ordering must not depend on each cashier's clock or on
    // how long their request took to reach Neon. Stamp newly created records
    // with one server time before the payload is persisted and audited.
    stampServerTimestamps(storedState, nextState, new Date());

    const nextVersion = dbVersion + 1;
    const actor = { id: user.id, email: user.email, name: user.name, role: user.role, username: user.username };
    const { payload: stampedPayload, actions } = prepareAuditStateChange(
      existing.length ? existing[0].payload : null,
      JSON.stringify(nextState),
      actor,
      body.intent ?? "general",
    );

    if (existing.length) {
      // Compare-and-swap: only write if the row still has the version we validated against.
      const updated = await db
        .update(appState)
        .set({ payload: stampedPayload, version: nextVersion, updatedAt: new Date() })
        .where(and(eq(appState.id, STATE_ID), eq(appState.version, dbVersion)))
        .returning({ version: appState.version });
      if (!updated.length) {
        const now = await db
          .select({ payload: appState.payload, version: appState.version })
          .from(appState)
          .where(eq(appState.id, STATE_ID))
          .limit(1);
        return NextResponse.json(
          {
            error: "state_conflict",
            message: "State was updated elsewhere. Reloading to reconcile.",
            version: now.length ? now[0].version : 0,
            payload: now.length ? now[0].payload : null,
          },
          { status: 409 },
        );
      }
    } else {
      const created = await db.insert(appState).values({
        id: STATE_ID,
        payload: stampedPayload,
        version: nextVersion,
      }).onConflictDoNothing().returning({ version: appState.version });
      if (!created.length) {
        const latest = await db
          .select({ payload: appState.payload, version: appState.version })
          .from(appState)
          .where(eq(appState.id, STATE_ID))
          .limit(1);
        return NextResponse.json(
          {
            error: "state_conflict",
            message: "State was created in another session. Reloading to reconcile.",
            version: latest.length ? latest[0].version : 0,
            payload: latest.length ? latest[0].payload : null,
          },
          { status: 409 },
        );
      }
    }

    await writeAuditEntries(actions, actor);
    return NextResponse.json({ ok: true, version: nextVersion, auditEvents: actions.length });
  } catch (e) {
    console.error("POST /api/state error:", e);
    return NextResponse.json({ error: "failed to save state" }, { status: 500 });
  }
}

export async function DELETE() {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Sign in required" }, { status: 401 });
  const defs = await getRoleDefinitions();
  if (normalizeRole(user.role, defs.map((d) => d.key)) !== "owner") {
    return NextResponse.json({ error: "Only an owner can erase all data" }, { status: 403 });
  }
  try {
    await recordAudit(
      {
        action: "data.erase",
        entityType: "app_state",
        entityId: STATE_ID,
        summary: "All business data erased by owner",
        intent: "data",
      },
      { id: user.id, email: user.email, name: user.name, role: user.role, username: user.username },
    );
    await db.delete(appState).where(eq(appState.id, STATE_ID));
    return NextResponse.json({ ok: true });
  } catch (e) {
    console.error("DELETE /api/state error:", e);
    return NextResponse.json({ error: "failed to clear state" }, { status: 500 });
  }
}
