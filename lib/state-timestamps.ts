// Stock and activity records carry a client-generated `date`/`time`/`ts`. With
// several browsers talking to a database over the network those clocks disagree,
// so the stock log can show sales in the wrong order. The server stamps newly
// created records with one authoritative timestamp derived from the database
// server's clock at commit time. Existing records are never restamped.

const EVENT_ARRAYS = [
  "activity",
  "sales",
  "payments",
  "refunds",
  "layaways",
  "orders",
  "receivings",
  "transfers",
  "cashbook",
  "customerCredits",
  "exchanges",
  "stocktakes",
  "accountTransfers",
  "recons",
  "expenses",
] as const;

type Row = Record<string, unknown>;

function isRow(value: unknown): value is Row {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function keyOf(row: Row, index: number): string {
  const key = row.id ?? row.ref ?? row.reference ?? row.txnId ?? row.sku ?? row.code;
  return key === undefined || key === "" ? `index:${index}` : String(key);
}

// Activity rows have no stable id and are a rolling 12-item, newest-first list.
// The previous list should appear unchanged as a contiguous tail of the new one,
// so the rows before it are the genuinely new events. Comparing by content
// avoids treating a repeated reference (e.g. a "Price updated" on the same
// product) as a re-creation.
function newActivityRows(previous: unknown, next: unknown[]): Row[] {
  if (!Array.isArray(previous) || previous.length === 0) return next.filter(isRow);
  const signature = (row: Row) => {
    const copy = { ...row };
    delete copy.ts;
    delete copy.serverTs;
    delete copy.serverAt;
    return JSON.stringify(copy);
  };
  const first = previous.find(isRow);
  if (!first) return next.filter(isRow);
  const target = signature(first);
  const match = next.findIndex((row) => isRow(row) && signature(row) === target);
  if (match < 0) return next.filter(isRow);
  return next.slice(0, match).filter(isRow);
}

function stamp(row: Row, serverNow: Date, isActivity: boolean) {
  if (row.serverTs !== undefined) return;
  const ms = serverNow.getTime();
  row.serverTs = ms;
  row.serverAt = serverNow.toISOString();
  // The stock log orders by `ts` and shows "time ago" from it. Make it the
  // server's clock for newly recorded activity.
  if (isActivity) row.ts = ms;
}

export function stampServerTimestamps(
  previousState: Record<string, unknown> | null,
  nextState: Record<string, unknown>,
  serverNow: Date = new Date(),
): void {
  for (const key of EVENT_ARRAYS) {
    const next = nextState[key];
    if (!Array.isArray(next)) continue;
    const isActivity = key === "activity";
    const fresh = isActivity
      ? newActivityRows(previousState?.[key], next)
      : (() => {
          const before = new Set(
            (Array.isArray(previousState?.[key]) ? (previousState?.[key] as unknown[]) : []).map((row, index) =>
              isRow(row) ? keyOf(row, index) : `index:${index}`,
            ),
          );
          return next
            .map((row, index) => ({ row, index }))
            .filter(({ row, index }) => isRow(row) && !before.has(keyOf(row, index)))
            .map(({ row }) => row as Row);
        })();
    for (const row of fresh) stamp(row, serverNow, isActivity);
  }
}
