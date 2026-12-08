// Server-side write policy for /api/state.
//
// The client's `intent` is not trusted for authorization. Instead, the server diffs the
// stored payload against the incoming one and derives which app sections the save
// changes. Each section maps to the intent a role needs. Unknown keys and anything the
// rules do not understand fall back to "settings" (fail closed).

import { canRunIntent, type RoleDefinition } from "@/lib/roles";
import { hasSettingsDefault, SETTINGS_DEFAULTS } from "@/lib/settings-defaults";

type Json = unknown;
type Obj = Record<string, unknown>;

// Array sections: `edit` is needed when any existing item is removed or changed.
// `add` is needed when items are only appended. Without `add`, `edit` applies.
const ARRAY_RULES: Record<string, { edit: string; add?: string }> = {
  sales: { edit: "sales" },
  payments: { edit: "sales" },
  refunds: { edit: "sales" },
  layaways: { edit: "sales" },
  exchanges: { edit: "sales" },
  customers: { edit: "sales" },
  customerCredits: { edit: "sales" },
  activity: { edit: "sales" },
  migrations: { edit: "sales" },
  cashbook: { edit: "finance", add: "sales" },
  accounts: { edit: "finance" },
  accountTransfers: { edit: "finance" },
  expCats: { edit: "finance" },
  exCats: { edit: "finance" },
  recons: { edit: "finance" },
  categories: { edit: "inventory" },
  brands: { edit: "inventory" },
  receivings: { edit: "inventory" },
  transfers: { edit: "inventory" },
  stocktakes: { edit: "inventory" },
  suppliers: { edit: "orders" },
  orders: { edit: "orders" },
};

// Variant fields that describe stock levels or barcodes. The cashier's sale and lay-by
// flow changes stock, so it needs "sales" intent, but only when the stock change is
// justified by a matching sale, refund or lay-by (see findUnjustifiedStock). Barcodes are
// changed only by an owner or manager ("inventory"), except filling in a missing one.
const VARIANT_STOCK_KEYS = ["shop", "warehouse", "batches"];
const VARIANT_BARCODE_KEYS = ["barcode"];

// Settings keys any signed-in role may change.
const GENERAL_SETTINGS_KEYS = ["theme", "compactNumbers"];

export type PolicyRequirement = { section: string; intent: string };
export type PolicyResult = { ok: true } | { ok: false; sections: string[]; intents: string[] };

const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

// Stable JSON: object keys are sorted so that key order does not look like a change.
export function stableSig(value: Json): string {
  if (value === undefined) return "null";
  if (Array.isArray(value)) return "[" + value.map((v) => stableSig(v)).join(",") + "]";
  if (isObj(value)) {
    return (
      "{" +
      Object.keys(value)
        .filter((k) => value[k] !== undefined)
        .sort()
        .map((k) => JSON.stringify(k) + ":" + stableSig(value[k]))
        .join(",") +
      "}"
    );
  }
  return JSON.stringify(value);
}

function omit(obj: Obj, keys: string[]): Obj {
  const out: Obj = {};
  for (const k of Object.keys(obj)) if (!keys.includes(k)) out[k] = obj[k];
  return out;
}

// Multiset comparison of array items. Returns whether items were removed or changed,
// and whether items were only added.
function diffItems(prev: unknown[], next: unknown[]): { removed: boolean; added: boolean } {
  const count = new Map<string, number>();
  for (const item of prev) {
    const sig = stableSig(item);
    count.set(sig, (count.get(sig) ?? 0) + 1);
  }
  let added = false;
  for (const item of next) {
    const sig = stableSig(item);
    const left = count.get(sig) ?? 0;
    if (left > 0) count.set(sig, left - 1);
    else added = true;
  }
  let removed = false;
  for (const left of count.values()) if (left > 0) removed = true;
  return { removed, added };
}

function arrayOf(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

function addSection(out: Set<string>, section: string, intent: string) {
  out.add(section + "\u0000" + intent);
}

// Products: product-level metadata and product add/remove need "inventory".
// Variant stock levels and barcodes need "sales". Derived product cost follows stock.
function productSections(prevRaw: unknown, nextRaw: unknown, out: Set<string>) {
  const prev = arrayOf(prevRaw).filter(isObj);
  const next = arrayOf(nextRaw).filter(isObj);
  const prevArr = arrayOf(prevRaw);
  const nextArr = arrayOf(nextRaw);
  if (prevArr.length !== prev.length || nextArr.length !== next.length) {
    // Non-object products cannot be matched by id, so treat the whole list as inventory.
    if (stableSig(prevArr) !== stableSig(nextArr)) addSection(out, "products", "inventory");
    return;
  }
  const keyOf = (p: Obj) => (p.id === undefined || p.id === null ? null : String(p.id));
  const prevById = new Map<string, Obj>();
  const nextById = new Map<string, Obj>();
  for (const p of prev) {
    const k = keyOf(p);
    if (k === null || prevById.has(k)) {
      addSection(out, "products", "inventory");
      return;
    }
    prevById.set(k, p);
  }
  for (const p of next) {
    const k = keyOf(p);
    if (k === null || nextById.has(k)) {
      addSection(out, "products", "inventory");
      return;
    }
    nextById.set(k, p);
  }
  for (const k of new Set([...prevById.keys(), ...nextById.keys()])) {
    const a = prevById.get(k);
    const b = nextById.get(k);
    if (!a || !b) {
      addSection(out, "products", "inventory");
      continue;
    }
    if (stableSig(a) === stableSig(b)) continue;

    const aVariants = arrayOf(a.variants);
    const bVariants = arrayOf(b.variants);
    const productMeta = (p: Obj) => omit(p, ["variants", "cost"]);
    let needInventory = stableSig(productMeta(a)) !== stableSig(productMeta(b));
    if (aVariants.length !== bVariants.length) needInventory = true;

    let stockChanged = false;
    let barcodeChanged = false;
    if (!needInventory) {
      for (let i = 0; i < aVariants.length; i++) {
        const va = isObj(aVariants[i]) ? (aVariants[i] as Obj) : null;
        const vb = isObj(bVariants[i]) ? (bVariants[i] as Obj) : null;
        if (!va || !vb) {
          needInventory = true;
          break;
        }
        const strip = [...VARIANT_STOCK_KEYS, ...VARIANT_BARCODE_KEYS];
        if (stableSig(omit(va, strip)) !== stableSig(omit(vb, strip))) {
          needInventory = true;
          break;
        }
        if (VARIANT_STOCK_KEYS.some((f) => stableSig(va[f]) !== stableSig(vb[f]))) stockChanged = true;
        if (VARIANT_BARCODE_KEYS.some((f) => stableSig(va[f]) !== stableSig(vb[f]))) {
          // Changing a barcode that is already set is an inventory edit. Filling in a missing one is sales.
          if (hasText(va.barcode)) {
            needInventory = true;
            break;
          }
          barcodeChanged = true;
        }
      }
    }
    if (!needInventory && stableSig(a.cost) !== stableSig(b.cost) && !stockChanged) {
      // Cost is recalculated from batches. A cost change with no stock change is a manual edit.
      needInventory = true;
    }
    if (needInventory) {
      addSection(out, "products", "inventory");
    } else if (stockChanged || barcodeChanged || stableSig(a.cost) !== stableSig(b.cost)) {
      addSection(out, "products", "sales");
    }
  }
}

function settingsSections(prevRaw: unknown, nextRaw: unknown, out: Set<string>) {
  const prev = isObj(prevRaw) ? prevRaw : {};
  const next = isObj(nextRaw) ? nextRaw : {};
  for (const k of new Set([...Object.keys(prev), ...Object.keys(next)])) {
    const a = prev[k];
    const b = next[k];
    if (stableSig(a) === stableSig(b)) continue;
    if (a === undefined) {
      // A key the app adds with its default value (for example a newer default) must not
      // block a cashier's load-time migration save. Any other new key needs settings.
      const isDefault = hasSettingsDefault(k) && stableSig(b) === stableSig(SETTINGS_DEFAULTS[k]);
      if (GENERAL_SETTINGS_KEYS.includes(k) || isDefault) addSection(out, "settings", "general");
      else addSection(out, "settings", "settings");
      continue;
    }
    if (GENERAL_SETTINGS_KEYS.includes(k)) addSection(out, "settings", "general");
    else addSection(out, "settings", "settings");
  }
}

function hasText(v: unknown): boolean {
  return v !== undefined && v !== null && String(v).trim() !== "";
}

function sameOrEmpty(a: unknown, b: unknown): boolean {
  const norm = (v: unknown) => (v === undefined ? null : v);
  return stableSig(norm(a)) === stableSig(norm(b));
}

// Derives the sections a save changes. `prevPayload` is the stored state (null when none).
export function requiredPolicyForSave(prevPayload: Obj | null, nextPayload: Obj): PolicyRequirement[] {
  const prev: Obj = prevPayload ?? {};
  const out = new Set<string>();
  const keys = new Set([...Object.keys(prev), ...Object.keys(nextPayload)]);

  for (const key of keys) {
    const a = prev[key];
    const b = nextPayload[key];
    if (key === "products") {
      productSections(a, b, out);
      continue;
    }
    if (key === "settings") {
      settingsSections(a, b, out);
      continue;
    }
    if (key === "notifRead") {
      if (!sameOrEmpty(a, b)) addSection(out, key, "general");
      continue;
    }
    if (key === "barcodeMigrationBackup") {
      if (!sameOrEmpty(a, b)) addSection(out, key, "sales");
      continue;
    }
    const rule = ARRAY_RULES[key];
    if (rule) {
      const prevItems = arrayOf(a);
      const nextItems = arrayOf(b);
      if (stableSig(prevItems) === stableSig(nextItems)) continue;
      const { removed, added } = diffItems(prevItems, nextItems);
      if (removed) addSection(out, key, rule.edit);
      else if (added) addSection(out, key, rule.add ?? rule.edit);
      continue;
    }
    // Unknown key: fail closed.
    if (!sameOrEmpty(a, b)) addSection(out, key, "settings");
  }

  return [...out].map((entry) => {
    const [section, intent] = entry.split("\u0000");
    return { section, intent };
  });
}

// Stock levels are only "sales" work when each change is explained by a sale, a restocking
// refund, or a lay-by hold or release. Returns the variant keys ("productId|sku") whose
// shop or warehouse change is not explained. A non-empty result means the change needs
// "inventory" intent. Fails closed: unexpected shapes return a marker key.
//
// Known limits: removed sale rows are ignored (so deleting a sale is blocked for cashiers),
// batch quantities and costs are not verified, and pending load-time migrations
// (such as stage30-single-shop-v89, which sets warehouse to 0) need an owner to load first.
const STOCK_SHAPE_ERROR = "invalid-stock-shape";

function num(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
}

// Items present in `next` that have no match in `prev` (multiset difference).
function addedItemsOf(prev: unknown[], next: unknown[]): unknown[] {
  const count = new Map<string, number>();
  for (const item of prev) {
    const sig = stableSig(item);
    count.set(sig, (count.get(sig) ?? 0) + 1);
  }
  const added: unknown[] = [];
  for (const item of next) {
    const sig = stableSig(item);
    const left = count.get(sig) ?? 0;
    if (left > 0) count.set(sig, left - 1);
    else added.push(item);
  }
  return added;
}

const variantKey = (productId: unknown, sku: unknown) => `${String(productId)}|${String(sku)}`;

// Shop and warehouse counts per variant, or null when the products list has an unexpected shape.
function stockLevels(products: unknown): Map<string, { shop: number; warehouse: number }> | null {
  const out = new Map<string, { shop: number; warehouse: number }>();
  for (const p of arrayOf(products)) {
    if (!isObj(p) || p.id === undefined || p.id === null) return null;
    for (const v of arrayOf(p.variants)) {
      if (!isObj(v) || v.sku === undefined || v.sku === null) return null;
      const key = variantKey(p.id, v.sku);
      if (out.has(key)) return null;
      out.set(key, { shop: num(v.shop) ?? 0, warehouse: num(v.warehouse) ?? 0 });
    }
  }
  return out;
}

// Quantities each variant is holding for active or completed lay-bys.
function heldByLayaways(layaways: unknown): Map<string, number> | null {
  const out = new Map<string, number>();
  for (const l of arrayOf(layaways)) {
    if (!isObj(l)) return null;
    if (l.status !== "Active" && l.status !== "Completed") continue;
    for (const it of arrayOf(l.items)) {
      if (!isObj(it)) return null;
      const qty = num(it.qty);
      if (qty === null) return null;
      const key = variantKey(it.productId, it.sku);
      out.set(key, (out.get(key) ?? 0) + qty);
    }
  }
  return out;
}

export function findUnjustifiedStock(prevPayload: Obj | null, nextPayload: Obj): string[] {
  const prev: Obj = prevPayload ?? {};
  const next: Obj = nextPayload;
  const prevLevels = stockLevels(prev.products);
  const nextLevels = stockLevels(next.products);
  if (!prevLevels || !nextLevels) return [STOCK_SHAPE_ERROR];

  const expected = new Map<string, { shop: number; warehouse: number }>();
  const bad = new Set<string>();
  const addExpected = (key: string, field: "shop" | "warehouse", qty: number) => {
    const e = expected.get(key) ?? { shop: 0, warehouse: 0 };
    e[field] += qty;
    expected.set(key, e);
  };

  // New sales rows. Lay-by completion rows (with layId) do not move stock: the hold did that.
  const newSales = addedItemsOf(arrayOf(prev.sales), arrayOf(next.sales));
  for (const row of newSales) {
    if (!isObj(row)) return [STOCK_SHAPE_ERROR];
    if (hasText(row.layId)) continue;
    const qty = num(row.qty);
    const loc = String(row.location ?? "").toLowerCase();
    if (qty === null || (loc !== "shop" && loc !== "warehouse")) {
      bad.add(variantKey(row.productId, row.variantSku));
      continue;
    }
    addExpected(variantKey(row.productId, row.variantSku), loc, -qty);
  }

  // Sale rows of a transaction, in the order the refund's line indexes refer to them.
  const salesRowsOf = (txnId: unknown) =>
    arrayOf(next.sales).filter((s) => isObj(s) && String((s.transactionId || s.id) ?? "") === String(txnId));

  // New refunds that restock items put them back on the shop floor.
  const newRefunds = addedItemsOf(arrayOf(prev.refunds), arrayOf(next.refunds));
  for (const r of newRefunds) {
    if (!isObj(r)) return [STOCK_SHAPE_ERROR];
    if (r.restock !== true) continue;
    const rows = salesRowsOf(r.txnId);
    for (const x of arrayOf(r.lines)) {
      const n = isObj(x) ? num(x.n) : null;
      const qty = isObj(x) ? num(x.qty) : null;
      const line = n !== null && n >= 0 ? rows[n] : undefined;
      if (!isObj(line) || qty === null) {
        bad.add(`refund:${String(r.id ?? r.txnId)}`);
        continue;
      }
      addExpected(variantKey(line.productId, line.variantSku), "shop", qty);
    }
  }

  // Lay-by holds move stock from shop to held, and back on cancel.
  const heldPrev = heldByLayaways(prev.layaways);
  const heldNext = heldByLayaways(next.layaways);
  if (!heldPrev || !heldNext) return [STOCK_SHAPE_ERROR];
  for (const key of new Set([...heldPrev.keys(), ...heldNext.keys()])) {
    const delta = (heldNext.get(key) ?? 0) - (heldPrev.get(key) ?? 0);
    if (delta !== 0) addExpected(key, "shop", -delta);
  }

  // Compare the actual change with the explained change for every variant.
  for (const key of new Set([...prevLevels.keys(), ...nextLevels.keys(), ...expected.keys()])) {
    const a = prevLevels.get(key) ?? { shop: 0, warehouse: 0 };
    const b = nextLevels.get(key) ?? { shop: 0, warehouse: 0 };
    const e = expected.get(key) ?? { shop: 0, warehouse: 0 };
    const same = (x: number, y: number) => Math.abs(x - y) < 1e-9;
    if (!same(b.shop - a.shop, e.shop) || !same(b.warehouse - a.warehouse, e.warehouse)) bad.add(key);
  }
  return [...bad];
}

export function checkStatePolicy(
  role: string,
  prevPayload: Obj | null,
  nextPayload: Obj,
  defs?: readonly RoleDefinition[],
): PolicyResult {
  const requirements: PolicyRequirement[] = requiredPolicyForSave(prevPayload, nextPayload);
  if (!canRunIntent(role, "inventory", defs) && findUnjustifiedStock(prevPayload, nextPayload).length) {
    requirements.push({ section: "products", intent: "inventory" });
  }
  const denied = requirements.filter((r) => !canRunIntent(role, r.intent, defs));
  if (!denied.length) return { ok: true };
  return {
    ok: false,
    sections: [...new Set(denied.map((d) => d.section))],
    intents: [...new Set(denied.map((d) => d.intent))],
  };
}
