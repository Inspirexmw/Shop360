import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";

import { db } from "@/db";
import { appState } from "@/db/schema";
import { currentUser } from "@/lib/auth";
import { prepareAuditStateChange, writeAuditEntries } from "@/lib/audit";
import { getAppBuild } from "@/lib/app-build";
import { findCashbookViolation } from "@/lib/cashbook-guard";
import { findInsufficientFunds } from "@/lib/ledger-guard";
import { normalizeRole } from "@/lib/roles";
import { getRoleDefinitions } from "@/lib/role-store";
import { stampSalesperson } from "@/lib/salesperson";
import { mergeState } from "@/lib/state-merge";
import { checkStatePolicy, stableSig } from "@/lib/state-policy";
import { stampServerTimestamps } from "@/lib/state-timestamps";
import { STATE_ID } from "@/lib/state";

type Obj = Record<string, unknown>;
const noStoreHeaders = { "Cache-Control": "no-store" };
const arrayOf = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

function parseObject(value: unknown): Obj | null {
  if (typeof value !== "string") return null;
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Obj) : null;
  } catch {
    return null;
  }
}

// Merge path for ordinary business saves. It applies the browser's change to
// the current server state instead of replacing the whole blob, so concurrent
// sessions cannot clobber each other or produce false "role cannot change"
// errors from a stale snapshot. Data resets still use /api/state.
export async function POST(req: Request) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Sign in required" }, { status: 401, headers: noStoreHeaders });

  let body: { payload?: unknown; basePayload?: unknown; version?: unknown; build?: unknown; intent?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "invalid JSON body" }, { status: 400, headers: noStoreHeaders });
  }

  if (body.build !== getAppBuild()) {
    return NextResponse.json(
      { error: "app_updated", message: "Shop360 was updated. Reload to continue.", build: getAppBuild() },
      { status: 409 },
    );
  }

  const defs = await getRoleDefinitions();
  const role = normalizeRole(user.role, defs.map((d) => d.key));
  const intent = typeof body.intent === "string" && body.intent ? body.intent : "general";

  const next = parseObject(body.payload);
  const base = parseObject(body.basePayload);
  if (!next || !base) {
    return NextResponse.json(
      { error: "invalid_sale_payload", message: "A loaded state and the sale snapshot are required." },
      { status: 400 },
    );
  }
  if (typeof body.version !== "number" || !Number.isInteger(body.version) || body.version < 0) {
    return NextResponse.json(
      { error: "state_version_required", message: "A valid loaded state version is required before saving." },
      { status: 400 },
    );
  }

  // The intended change must be legal for this role, checked against the state
  // the browser actually based the sale on — not against newer server state.
  const intended = checkStatePolicy(role, base, next, defs);
  if (!intended.ok) {
    return NextResponse.json(
      {
        error: "forbidden_section",
        message: `Your role cannot change: ${intended.sections.join(", ")}.`,
        sections: intended.sections,
      },
      { status: 403 },
    );
  }

  const actor = { id: user.id, email: user.email, name: user.name, role: user.role, username: user.username };

  for (let attempt = 0; attempt < 3; attempt++) {
    const rows = await db
      .select({ version: appState.version, payload: appState.payload })
      .from(appState)
      .where(eq(appState.id, STATE_ID))
      .limit(1);
    const dbVersion = rows[0]?.version ?? 0;
    if ((body.version as number) > dbVersion) {
      return NextResponse.json(
        { error: "state_conflict", message: "State was updated elsewhere. Reloading to reconcile.", version: dbVersion, payload: rows[0]?.payload ?? null },
        { status: 409 },
      );
    }

    const storedPayload = rows[0]?.payload ?? null;
    const stored = parseObject(storedPayload) ?? {};

    // Replay protection: if this sale is already in the database, do not apply
    // it a second time (e.g. a retried request after a lost response).
    const storedSaleSigs = new Set(arrayOf(stored.sales).map(stableSig));
    const addedSales = arrayOf(next.sales).filter((row) => !storedSaleSigs.has(stableSig(row)));
    if (!addedSales.length) {
      return NextResponse.json({ ok: true, version: dbVersion, unchanged: true, payload: storedPayload }, { headers: noStoreHeaders });
    }

    const merged = mergeState(base, next, stored);
    if (!merged.ok) {
      return NextResponse.json(
        {
          error: "insufficient_stock",
          message: `Stock changed for ${merged.sku}. Review the cart and try again.`,
          version: dbVersion,
          payload: storedPayload,
        },
        { status: 422 },
      );
    }

    const effective = merged.merged;
    const effectivePolicy = checkStatePolicy(role, stored, effective, defs);
    if (!effectivePolicy.ok) {
      return NextResponse.json(
        {
          error: "forbidden_section",
          message: `Your role cannot change: ${effectivePolicy.sections.join(", ")}.`,
          sections: effectivePolicy.sections,
          version: dbVersion,
        },
        { status: 403 },
      );
    }

    const funds = findInsufficientFunds(storedPayload, effective);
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
    const cashbookProblem = findCashbookViolation(storedPayload, effective);
    if (cashbookProblem) {
      return NextResponse.json({ error: "cashbook_rule", message: cashbookProblem, version: dbVersion }, { status: 422 });
    }

    stampServerTimestamps(stored, effective, new Date());
    stampSalesperson(storedPayload, effective, { id: user.id, name: user.name, username: user.username, email: user.email });

    const stampedPayload = JSON.stringify(effective);
    const nextVersion = dbVersion + 1;
    const { payload: finalPayload, actions } = prepareAuditStateChange(storedPayload, stampedPayload, actor, intent);

    const updated = storedPayload
      ? await db
          .update(appState)
          .set({ payload: finalPayload, version: nextVersion, updatedAt: new Date() })
          .where(and(eq(appState.id, STATE_ID), eq(appState.version, dbVersion)))
          .returning({ version: appState.version })
      : await db
          .insert(appState)
          .values({ id: STATE_ID, payload: finalPayload, version: nextVersion })
          .onConflictDoNothing()
          .returning({ version: appState.version });

    if (!updated.length) continue; // another write landed; re-merge onto the newest state

    await writeAuditEntries(actions, actor);
    return NextResponse.json(
      { ok: true, version: nextVersion, payload: finalPayload, auditEvents: actions.length },
      { headers: noStoreHeaders },
    );
  }

  return NextResponse.json(
    { error: "state_conflict", message: "State was updated elsewhere. Reloading to reconcile." },
    { status: 409 },
  );
}
