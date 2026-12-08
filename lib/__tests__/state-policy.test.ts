/* eslint-disable @typescript-eslint/no-explicit-any -- test fixtures use loose state shapes */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { checkStatePolicy, findUnjustifiedStock, requiredPolicyForSave, stableSig } from "../state-policy";
import { SETTINGS_DEFAULTS, SETTINGS_WITHOUT_SHOP_DEFAULT } from "../settings-defaults";

const base = () => ({
  products: [
    {
      id: 1, name: "Shoe", brand: "A", category: "Shoes", price: 100, cost: 50,
      variants: [{ sku: "S1", barcode: "SHOP360-1", color: "Red", size: "9", shop: 5, warehouse: 0, batches: [{ qty: 5, cost: 50 }] }],
    },
  ],
  sales: [], payments: [], refunds: [], layaways: [], customers: [], customerCredits: [], activity: [], migrations: ["m1"],
  cashbook: [], accounts: [{ id: "A1", name: "Till", openingBalance: 0 }], accountTransfers: [], expCats: [], exCats: [], recons: [],
  categories: [{ name: "Shoes" }], brands: [], receivings: [], transfers: [], stocktakes: [], suppliers: [], orders: [],
  notifRead: {}, barcodeMigrationBackup: null,
  settings: { name: "Shop", theme: "light", compactNumbers: false, layMinPct: 50 },
});
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));
const sections = (prev: any, next: any) => requiredPolicyForSave(prev, next).map((r) => `${r.section}:${r.intent}`).sort();
const cashier = (prev: any, next: any) => checkStatePolicy("cashier", prev, next);

test("no change needs no section", () => {
  expect(sections(base(), base())).toEqual([]);
});

test("cashier sale: new sale, stock decrement, derived cost, customer and cashbook entry", () => {
  const prev = base();
  const next = clone(prev) as any;
  next.sales.push({ id: "T1", transactionId: "T1", productId: 1, variantSku: "S1", qty: 1, location: "shop", total: 100 });
  next.payments.push({ id: "P1", amount: 100 });
  next.products[0].variants[0].shop = 4;
  next.products[0].variants[0].batches = [{ qty: 4, cost: 50 }];
  next.products[0].cost = 50.5;
  next.cashbook.push({ id: "CB1", dir: "in", amount: 100 });
  next.activity.push({ ref: "T1" });
  next.customers.push({ id: "C1" });
  expect(sections(prev, next)).toEqual(["activity:sales", "cashbook:sales", "customers:sales", "payments:sales", "products:sales", "sales:sales"]);
  expect(cashier(prev, next)).toEqual({ ok: true });
});

test("cashier price change is denied and named", () => {
  const next = clone(base()) as any;
  next.products[0].price = 1;
  const r = cashier(base(), next);
  expect(r).toEqual({ ok: false, sections: ["products"], intents: ["inventory"] });
});

test("product cost edit without stock change is inventory", () => {
  const next = clone(base()) as any;
  next.products[0].cost = 1;
  expect(cashier(base(), next).ok).toBe(false);
});

test("adding a product or changing a product name is inventory", () => {
  const n1 = clone(base()) as any;
  n1.products.push({ id: 2, name: "New", variants: [] });
  expect(cashier(base(), n1).ok).toBe(false);
  const n2 = clone(base()) as any;
  n2.products[0].name = "Renamed";
  expect(cashier(base(), n2).ok).toBe(false);
});

test("adding a variant is inventory even with stock fields", () => {
  const next = clone(base()) as any;
  next.products[0].variants.push({ sku: "S2", barcode: "X", shop: 0, warehouse: 0, batches: [] });
  expect(cashier(base(), next).ok).toBe(false);
});

test("barcode migration on load: owner may run it, cashier may not change an existing barcode", () => {
  const next = clone(base()) as any;
  next.products[0].variants[0].barcode = "SHOP360-NEW";
  next.migrations.push("shop360-short-code-v2");
  next.barcodeMigrationBackup = { at: "x" };
  expect(sections(base(), next)).toEqual(["barcodeMigrationBackup:sales", "migrations:sales", "products:inventory"]);
  expect(cashier(base(), next).ok).toBe(false);
  expect(checkStatePolicy("owner", base(), next)).toEqual({ ok: true });
});

test("cashier cannot change an existing barcode, even to another value", () => {
  const next = clone(base()) as any;
  next.products[0].variants[0].barcode = "SHOP360-2";
  expect(cashier(base(), next)).toEqual({ ok: false, sections: ["products"], intents: ["inventory"] });
});

test("cashier may fill in a missing barcode (sales intent)", () => {
  const prev = clone(base()) as any;
  prev.products[0].variants[0].barcode = "";
  const next = clone(prev) as any;
  next.products[0].variants[0].barcode = "SHOP360-7";
  expect(sections(prev, next)).toEqual(["products:sales"]);
  expect(cashier(prev, next)).toEqual({ ok: true });
});

test("stripping stock/barcode does not hide meta changes in the same product", () => {
  const next = clone(base()) as any;
  next.products[0].variants[0].shop = 1;
  next.products[0].brand = "B";
  expect(cashier(base(), next).ok).toBe(false);
});

test("removing a record is edit intent (cashier denied for finance arrays)", () => {
  const prev = base() as any;
  prev.accounts.push({ id: "A2" });
  const next = clone(prev) as any;
  next.accounts = [next.accounts[0]];
  expect(cashier(prev, next).ok).toBe(false);
  expect(sections(prev, next)).toEqual(["accounts:finance"]);
});

test("cashbook: cashier may add entries but not edit or remove them", () => {
  const prev = base() as any;
  prev.cashbook.push({ id: "CB0", amount: 5 });
  const add = clone(prev) as any;
  add.cashbook.push({ id: "CB9", amount: 1 });
  expect(cashier(prev, add).ok).toBe(true);
  const edit = clone(prev) as any;
  edit.cashbook[0].amount = 99;
  expect(cashier(prev, edit).ok).toBe(false);
});

test("cashier stock change with no matching sale is denied", () => {
  const next = clone(base()) as any;
  next.products[0].variants[0].shop = 2; // -3 with no sale row
  next.products[0].variants[0].batches = [{ qty: 2, cost: 50 }];
  expect(findUnjustifiedStock(base(), next)).toEqual(["1|S1"]);
  expect(cashier(base(), next)).toEqual({ ok: false, sections: ["products"], intents: ["inventory"] });
  expect(checkStatePolicy("owner", base(), next)).toEqual({ ok: true });
});

test("stock increase by cashier with no refund is denied", () => {
  const next = clone(base()) as any;
  next.products[0].variants[0].shop = 9;
  expect(cashier(base(), next).ok).toBe(false);
});

test("sale from warehouse decrements warehouse only", () => {
  const prev = clone(base()) as any;
  prev.products[0].variants[0].warehouse = 3;
  const next = clone(prev) as any;
  next.sales.push({ id: "T2", transactionId: "T2", productId: 1, variantSku: "S1", qty: 2, location: "warehouse" });
  next.products[0].variants[0].warehouse = 1;
  expect(findUnjustifiedStock(prev, next)).toEqual([]);
  next.products[0].variants[0].shop = 4; // shop also changed: not explained
  expect(findUnjustifiedStock(prev, next)).toEqual(["1|S1"]);
});

test("sale row with unknown location is unjustified", () => {
  const next = clone(base()) as any;
  next.sales.push({ id: "T3", productId: 1, variantSku: "S1", qty: 1, location: "Van" });
  next.products[0].variants[0].shop = 4;
  expect(findUnjustifiedStock(base(), next)).toEqual(["1|S1"]);
});

test("refund with restock returns the line's quantity to shop; without restock it does not", () => {
  const prev = base() as any;
  prev.sales.push({ id: "T9", transactionId: "T9", productId: 1, variantSku: "S1", qty: 2, location: "shop" });
  prev.products[0].variants[0].shop = 3;
  const restock = clone(prev) as any;
  restock.refunds.push({ id: "RF-1", txnId: "T9", restock: true, lines: [{ n: 0, qty: 2 }] });
  restock.products[0].variants[0].shop = 5;
  expect(findUnjustifiedStock(prev, restock)).toEqual([]);
  expect(cashier(prev, restock)).toEqual({ ok: true });

  const noRestock = clone(prev) as any;
  noRestock.refunds.push({ id: "RF-2", txnId: "T9", restock: false, lines: [{ n: 0, qty: 2 }] });
  noRestock.products[0].variants[0].shop = 5;
  expect(findUnjustifiedStock(prev, noRestock)).toEqual(["1|S1"]);
  expect(cashier(prev, noRestock).ok).toBe(false);
});

test("refund line pointing at a missing sale row is unjustified", () => {
  const prev = base() as any;
  const next = clone(prev) as any;
  next.refunds.push({ id: "RF-3", txnId: "NOPE", restock: true, lines: [{ n: 0, qty: 1 }] });
  next.products[0].variants[0].shop = 6;
  expect(findUnjustifiedStock(prev, next).length).toBeGreaterThan(0);
});

test("lay-by create holds stock from shop; cancel releases it; completion does not move stock", () => {
  const lay = { id: "L1", status: "Active", items: [{ productId: 1, sku: "S1", qty: 2 }] };
  const create = clone(base()) as any;
  create.layaways.push(lay);
  create.products[0].variants[0].shop = 3;
  expect(findUnjustifiedStock(base(), create)).toEqual([]);
  expect(cashier(base(), create)).toEqual({ ok: true });

  // Cancel: status changes to Cancelled, shop gets the units back.
  const cancel = clone(create) as any;
  cancel.layaways[0].status = "Cancelled";
  cancel.products[0].variants[0].shop = 5;
  expect(findUnjustifiedStock(create, cancel)).toEqual([]);

  // Complete: status Completed (still held), sale row with layId, no stock change.
  const complete = clone(create) as any;
  complete.layaways[0].status = "Completed";
  complete.sales.push({ id: "T5", productId: 1, variantSku: "S1", qty: 2, location: "Shop", layId: "L1" });
  expect(findUnjustifiedStock(create, complete)).toEqual([]);
});

test("lay-by hold without a matching stock change is denied", () => {
  const next = clone(base()) as any;
  next.layaways.push({ id: "L2", status: "Active", items: [{ productId: 1, sku: "S1", qty: 1 }] });
  expect(cashier(base(), next).ok).toBe(false);
});

test("settings: theme for everyone, other settings owner-level, new default keys allowed", () => {
  const theme = clone(base()) as any;
  theme.settings.theme = "dark";
  expect(sections(base(), theme)).toEqual(["settings:general"]);
  expect(cashier(base(), theme).ok).toBe(true);
  const name = clone(base()) as any;
  name.settings.name = "Other";
  expect(sections(base(), name)).toEqual(["settings:settings"]);
  expect(cashier(base(), name).ok).toBe(false);
  const prevNoLay = clone(base()) as any;
  delete prevNoLay.settings.layMinPct;
  const addedDefault = clone(prevNoLay) as any;
  addedDefault.settings.layMinPct = 50;
  expect(cashier(prevNoLay, addedDefault).ok).toBe(true);
  const addedOther = clone(prevNoLay) as any;
  addedOther.settings.layMinPct = 80;
  expect(cashier(prevNoLay, addedOther).ok).toBe(false);
  const added = clone(base()) as any;
  added.settings.newDefault = 3;
  expect(cashier(base(), added).ok).toBe(false);
});

test("settings defaults match the client's SHOP object in legacy/scripts/00.js", () => {
  const src = readFileSync(join(__dirname, "../../legacy/scripts/00.js"), "utf8");
  const line = src.split("\n").find((l) => l.startsWith("const SHOP="));
  expect(line).toBeDefined();
  const SHOP = new Function(line + "\nreturn SHOP;")() as Record<string, unknown>;
  for (const k of Object.keys(SHOP)) {
    expect(stableSig(SHOP[k])).toBe(stableSig(SETTINGS_DEFAULTS[k]));
  }
  const missing = Object.keys(SETTINGS_DEFAULTS).filter((k) => !(k in SHOP)).sort();
  expect(missing).toEqual([...SETTINGS_WITHOUT_SHOP_DEFAULT].sort());
});

test("unknown top-level key fails closed", () => {
  const next = clone(base()) as any;
  next.mystery = [1];
  expect(sections(base(), next)).toEqual(["mystery:settings"]);
  expect(cashier(base(), next).ok).toBe(false);
});

test("suppliers and orders need orders intent", () => {
  const next = clone(base()) as any;
  next.orders.push({ id: "O1" });
  expect(cashier(base(), next)).toEqual({ ok: false, sections: ["orders"], intents: ["orders"] });
});

test("first save with no stored payload is evaluated against empty state", () => {
  const r = checkStatePolicy("manager", null, base());
  expect(r.ok).toBe(false); // settings and finance keys are not manager-level
  expect(checkStatePolicy("owner", null, base())).toEqual({ ok: true });
});
