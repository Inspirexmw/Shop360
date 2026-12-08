/* eslint-disable @typescript-eslint/no-explicit-any -- test fixtures use loose state shapes */
import { expect, test } from "bun:test";
import { checkStatePolicy, requiredPolicyForSave } from "../state-policy";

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
  next.sales.push({ id: "T1", total: 100, lines: [{ sku: "S1" }] });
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

test("barcode migration on load (product barcode change) is allowed for cashier", () => {
  const next = clone(base()) as any;
  next.products[0].variants[0].barcode = "SHOP360-NEW";
  next.migrations.push("shop360-short-code-v2");
  next.barcodeMigrationBackup = { at: "x" };
  expect(sections(base(), next)).toEqual(["barcodeMigrationBackup:sales", "migrations:sales", "products:sales"]);
  expect(cashier(base(), next)).toEqual({ ok: true });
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

test("settings: theme for everyone, other settings owner-level, new default keys allowed", () => {
  const theme = clone(base()) as any;
  theme.settings.theme = "dark";
  expect(sections(base(), theme)).toEqual(["settings:general"]);
  expect(cashier(base(), theme).ok).toBe(true);
  const name = clone(base()) as any;
  name.settings.name = "Other";
  expect(sections(base(), name)).toEqual(["settings:settings"]);
  expect(cashier(base(), name).ok).toBe(false);
  const added = clone(base()) as any;
  added.settings.newDefault = 3;
  expect(cashier(base(), added).ok).toBe(true);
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
