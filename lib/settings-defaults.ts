// Default values for the settings keys the client writes. Keep in sync with `SHOP` in
// legacy/scripts/00.js. A test checks this, so the two cannot drift apart silently.
//
// `linkOrders` and `dashName` have no value in SHOP. The client treats an absent
// `linkOrders` as on (`!== false`) and an empty `dashName` as "use the app name".

export const SETTINGS_DEFAULTS: Readonly<Record<string, unknown>> = {
  bizType: "general",
  appName: "Shop360",
  powered: true,
  name: "Your Shop Name",
  address: "Shop address, City",
  phone: "+265 000 000 000",
  footer: "Thank you for shopping with us!",
  cashier: "Owner",
  tin: "",
  vatOn: false,
  vatRate: 17.5,
  layMinPct: 50,
  alerts: { low: 2, cat: {}, layDays: 3, orderDays: 7, maxDisc: 20, margin: 25 },
  linkOrders: true,
  dashName: "",
};

// Keys in SETTINGS_DEFAULTS that the client's SHOP object does not define.
export const SETTINGS_WITHOUT_SHOP_DEFAULT: readonly string[] = ["linkOrders", "dashName"];

export function hasSettingsDefault(key: string): boolean {
  return Object.prototype.hasOwnProperty.call(SETTINGS_DEFAULTS, key);
}
