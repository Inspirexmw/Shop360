// Server-side write policy for /api/state.
//
// The client's `intent` is not trusted for authorization. Instead, the server diffs the
// stored payload against the incoming one and derives which app sections the save
// changes. Each section maps to the intent a role needs. Unknown keys and anything the
// rules do not understand fall back to "settings" (fail closed).

import { canRunIntent, type RoleDefinition } from "@/lib/roles";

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

// Variant fields that describe stock levels or barcodes (the cashier's sale and
// lay-by flow changes these, so they need the "sales" intent, not "inventory").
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
        if (VARIANT_BARCODE_KEYS.some((f) => stableSig(va[f]) !== stableSig(vb[f]))) barcodeChanged = true;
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
      // A key added by a newer default value (for example a new setting default) must not
      // block a cashier's load-time migration save. Changing or removing values still needs settings.
      addSection(out, "settings", "general");
      continue;
    }
    if (GENERAL_SETTINGS_KEYS.includes(k)) addSection(out, "settings", "general");
    else addSection(out, "settings", "settings");
  }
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

export function checkStatePolicy(
  role: string,
  prevPayload: Obj | null,
  nextPayload: Obj,
  defs?: readonly RoleDefinition[],
): PolicyResult {
  const requirements = requiredPolicyForSave(prevPayload, nextPayload);
  const denied = requirements.filter((r) => !canRunIntent(role, r.intent, defs));
  if (!denied.length) return { ok: true };
  return {
    ok: false,
    sections: [...new Set(denied.map((d) => d.section))],
    intents: [...new Set(denied.map((d) => d.intent))],
  };
}
