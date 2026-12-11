// Three-way merge for state saves.
//
// The browser sends the state it loaded (`base`), its optimistic result (`next`)
// and the server merges the change into the current authoritative state
// (`stored`). This preserves another session's concurrent work instead of
// overwriting it with an older full-state snapshot.
//
// - Array records: exact additions are appended, exact removals are removed,
//   changed records are copied field-by-field onto their stored counterpart.
// - Products: metadata is replaced, but stock and FIFO batch quantities are
//   applied as deltas so two simultaneous sales both decrement stock.
// - Objects (settings etc.): only fields actually changed by the client are
//   copied, so an unrelated setting changed elsewhere survives.
//
// All permission decisions are made by the caller on `base -> next` (the
// user's real intent) and again on `stored -> merged`.

import { stableSig } from "@/lib/state-policy";

type Obj = Record<string, unknown>;

const PREPEND_KEYS = new Set(["sales", "layaways", "customerCredits", "receivings", "orders", "customers"]);

const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const arrayOf = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const num = (v: unknown): number => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : 0;
};
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

function keyOf(row: unknown): string {
  if (!isObj(row)) return "index";
  const key = row.id ?? row.ref ?? row.reference ?? row.sku ?? row.code ?? row.transactionId;
  return key === undefined || key === "" || key === null ? "index" : String(key);
}

function groupByKey(rows: unknown[]): Map<string, unknown[]> {
  const out = new Map<string, unknown[]>();
  for (const row of rows) {
    const key = keyOf(row);
    if (!out.has(key)) out.set(key, []);
    out.get(key)!.push(row);
  }
  return out;
}

// Multiset difference by exact signature, used for pure additions/removals.
function signatureCounts(rows: unknown[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const row of rows) {
    const sig = stableSig(row);
    out.set(sig, (out.get(sig) ?? 0) + 1);
  }
  return out;
}

function consumeOne(counts: Map<string, number>, sig: string): boolean {
  const left = counts.get(sig) ?? 0;
  if (left <= 0) return false;
  counts.set(sig, left - 1);
  return true;
}

function applyArray(base: unknown, next: unknown, stored: unknown, prepend: boolean): unknown[] {
  const baseArr = arrayOf(base);
  const nextArr = arrayOf(next);
  const result = arrayOf(stored).map(clone);

  const baseCounts = signatureCounts(baseArr);
  const baseKeys = new Set(baseArr.map(keyOf));
  const additions: unknown[] = [];
  for (const row of nextArr) {
    if (consumeOne(baseCounts, stableSig(row))) continue; // unchanged, already present
    if (baseKeys.has(keyOf(row))) continue; // modified version of an existing row
    additions.push(row);
  }
  for (const [sig, count] of baseCounts) {
    for (let n = 0; n < count; n++) {
      const index = result.findIndex((row) => stableSig(row) === sig);
      if (index >= 0) result.splice(index, 1);
    }
  }

  const seen = new Set(result.map(stableSig));
  const fresh = additions.filter((row) => !seen.has(stableSig(row)));

  const baseGroups = groupByKey(baseArr);
  const nextGroups = groupByKey(nextArr);
  const resultGroups = groupByKey(result);
  for (const [key, nextRows] of nextGroups) {
    if (!baseGroups.has(key)) continue; // pure additions are appended above
    const baseRows = baseGroups.get(key) ?? [];
    let storedRows = resultGroups.get(key);
    if (!storedRows) {
      storedRows = [];
      resultGroups.set(key, storedRows);
    }
    for (let i = 0; i < nextRows.length; i++) {
      const b = baseRows[i];
      const n = nextRows[i];
      if (!isObj(n) || stableSig(b) === stableSig(n)) continue;
      const target = storedRows[i];
      if (!isObj(target)) {
        fresh.push(n);
        continue;
      }
      const bObj = isObj(b) ? b : undefined;
      for (const field of Object.keys(n)) {
        if (stableSig(bObj?.[field]) === stableSig(n[field])) continue;
        const baseField = bObj?.[field];
        const nextField = n[field];
        const targetField = target[field];
        if (Array.isArray(baseField) || Array.isArray(nextField) || Array.isArray(targetField)) {
          // Concurrent additions inside a record (e.g. two payments on one
          // lay-by) are merged rather than one replacing the other.
          target[field] = applyArray(baseField, nextField, targetField, false);
        } else if (isObj(baseField) || isObj(nextField) || isObj(targetField)) {
          target[field] = mergeObject(baseField, nextField, targetField);
        } else {
          target[field] = clone(nextField);
        }
      }
    }
  }

  if (prepend) return [...fresh, ...result];
  return [...result, ...fresh];
}

function mergeObject(base: unknown, next: unknown, stored: unknown): Obj {
  const result = isObj(stored) ? clone(stored) : {};
  const b = isObj(base) ? base : {};
  const n = isObj(next) ? next : {};
  for (const key of Object.keys(n)) {
    if (stableSig(b[key]) !== stableSig(n[key])) result[key] = clone(n[key]);
  }
  return result;
}

function productMap(products: unknown): Map<string, Obj> {
  const out = new Map<string, Obj>();
  for (const p of arrayOf(products)) {
    if (!isObj(p) || p.id === undefined || p.id === null) continue;
    out.set(String(p.id), p);
  }
  return out;
}

function variantMap(product: Obj | undefined): Map<string, Obj> {
  const out = new Map<string, Obj>();
  if (!product) return out;
  for (const v of arrayOf(product.variants)) {
    if (!isObj(v) || v.sku === undefined || v.sku === null) continue;
    out.set(String(v.sku), v);
  }
  return out;
}

function applyStockDeltas(base: Obj, next: Obj, stored: Obj): { error: "insufficient_stock"; sku: string } | null {
  const baseProducts = productMap(base.products);
  const nextProducts = productMap(next.products);
  const targetProducts = productMap(stored.products);

  for (const [id, nextProduct] of nextProducts) {
    const baseProduct = baseProducts.get(id);
    const target = targetProducts.get(id);
    if (!target) continue;

    // Metadata that is not stock-derived is replaced from the client's result.
    for (const field of Object.keys(nextProduct)) {
      if (field === "variants") continue;
      if (stableSig(baseProduct?.[field]) !== stableSig(nextProduct[field])) target[field] = clone(nextProduct[field]);
    }

    const baseVariants = variantMap(baseProduct);
    const nextVariants = variantMap(nextProduct);
    const targetVariants = variantMap(target);
    for (const sku of new Set([...baseVariants.keys(), ...nextVariants.keys()])) {
      const bv = baseVariants.get(sku);
      const nv = nextVariants.get(sku);
      const tv = targetVariants.get(sku);
      if (!tv || !nv) continue;

      for (const field of Object.keys(nv)) {
        if (field === "shop" || field === "warehouse" || field === "batches") continue;
        if (stableSig(bv?.[field]) !== stableSig(nv[field])) tv[field] = clone(nv[field]);
      }

      for (const field of ["shop", "warehouse"] as const) {
        const delta = num(nv[field]) - num(bv?.[field]);
        if (!delta) continue;
        const value = num(tv[field]) + delta;
        if (value < 0) return { error: "insufficient_stock", sku };
        tv[field] = value;
      }

      const batchMap = (variant: Obj | undefined) => {
        const out = new Map<string, Obj>();
        for (const batch of arrayOf(variant?.batches)) {
          if (!isObj(batch) || batch.ref === undefined || batch.ref === null) continue;
          out.set(String(batch.ref), batch);
        }
        return out;
      };
      const nb = batchMap(nv);
      const bb = batchMap(bv);
      const tb = batchMap(tv);
      if (!Array.isArray(tv.batches)) tv.batches = [];
      for (const ref of new Set([...bb.keys(), ...nb.keys()])) {
        const delta = num(nb.get(ref)?.qty) - num(bb.get(ref)?.qty);
        if (!delta) continue;
        const targetBatch = tb.get(ref);
        if (!targetBatch) {
          if (delta > 0) (tv.batches as unknown[]).push(clone(nb.get(ref)));
          continue;
        }
        const qty = num(targetBatch.qty) + delta;
        if (qty < 0) return { error: "insufficient_stock", sku };
        targetBatch.qty = qty;
      }
    }
    // Variant removal within a product (policy checks permission).
    const removeSkus = [...baseVariants.keys()].filter((sku) => !nextVariants.has(sku));
    if (removeSkus.length && Array.isArray(target.variants)) {
      target.variants = (target.variants as unknown[]).filter(
        (v) => !(isObj(v) && v.sku !== undefined && v.sku !== null && removeSkus.includes(String(v.sku))),
      );
    }
  }
  return null;
}

export type MergeResult = { ok: true; merged: Obj } | { ok: false; error: "insufficient_stock"; sku: string };

export function mergeState(base: Obj, next: Obj, stored: Obj): MergeResult {
  const merged = clone(stored);
  const keys = new Set([...Object.keys(base), ...Object.keys(next), ...Object.keys(merged)]);

  for (const key of keys) {
    if (key === "products") {
      const baseProducts = productMap(base.products);
      const nextProducts = productMap(next.products);
      const seen = new Set(productMap(merged.products).keys());
      const added: unknown[] = [];
      for (const [id, product] of nextProducts) if (!baseProducts.has(id) && !seen.has(id)) added.push(product);
      // Honour a deletion the client actually made (policy checks permission).
      const removed = new Set([...baseProducts.keys()].filter((id) => !nextProducts.has(id)));
      const current = Array.isArray(merged.products) ? merged.products : [];
      const retained = removed.size
        ? current.filter((p) => !(isObj(p) && p.id !== undefined && p.id !== null && removed.has(String(p.id))))
        : current;
      merged.products = [...retained, ...added.map(clone)];
      continue;
    }
    const isArray = Array.isArray(base[key]) || Array.isArray(next[key]) || Array.isArray(merged[key]);
    if (isArray) {
      const mergedArray = applyArray(base[key], next[key], merged[key], PREPEND_KEYS.has(key));
      merged[key] = key === "activity" ? mergedArray.slice(0, 12) : mergedArray;
      continue;
    }
    if (isObj(base[key]) || isObj(next[key]) || isObj(merged[key])) {
      merged[key] = mergeObject(base[key], next[key], merged[key]);
      continue;
    }
    if (stableSig(base[key]) !== stableSig(next[key])) merged[key] = clone(next[key]);
  }

  const stockError = applyStockDeltas(base, next, merged);
  if (stockError) return { ok: false, ...stockError };
  return { ok: true, merged };
}

// Backwards-compatible name used by the first sale-only caller.
export const mergeSale = mergeState;
