import type { Crumb } from "@tobacco/ui";
import { BUYER_NAV_ITEMS } from "./buyer-nav";

const LABELS: Record<string, string> = {
  buyer: "Buyer Portal",
  new: "New",
  imports: "Invoices Import",
  invoices: "Buyer Invoices",
  purchases: "Purchase Register",
  manifests: "Bale Manifests",
  receiving: "Stock Management",
  shipments: "Dispatch To Warehouse",
  "in-transit": "In Transit",
  missing: "Missing Bales",
  reconciliation: "Receiving Reconciliation",
  inventory: "Warehouse Inventory",
  movements: "Warehouse Movements",
  processing: "Factory",
  companies: "Processing Companies",
  dispatches: "Dispatch History",
  blends: "Dispatch to Factory",
  receipts: "Processed Tobacco Received",
  returns: "Processing Returns",
  warehouses: "Buyer Warehouses",
  locations: "Bays & Rows",
  decks: "Decks & Pallets",
  components: "Tobacco Components",
  traceability: "Bale Traceability",
  reports: "Reports",
  admin: "Administration",
  users: "Buyer Users",
  company: "Company Profile",
  audit: "Audit History",
  account: "Account Settings",
};

/** A few full paths read differently from their last segment ("warehouses" is the plain warehouse list elsewhere). */
const PATH_LABELS: Record<string, string> = {
  "/buyer/processing/warehouses": "Processed Warehouses",
  "/buyer/processing/reconciliation": "Processing Reconciliation",
};

const REDIRECT: Record<string, string> = {
  "/buyer": "/buyer/dashboard",
  "/buyer/processing": "/buyer/processing/blends",
  "/buyer/reports": "/buyer/reports/purchases",
  "/buyer/admin": "/buyer/admin/users",
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Breadcrumbs from the URL. Record ids show as "Details"; pages can override by rendering their own PageHeader crumbs. */
export function buyerBreadcrumbsFor(pathname: string): Crumb[] {
  const segments = pathname.split("/").filter(Boolean);
  const crumbs: Crumb[] = [{ label: "Home", href: "/buyer/dashboard" }];
  let acc = "";
  segments.forEach((seg, i) => {
    acc += `/${seg}`;
    if (seg === "buyer" || seg === "dashboard") return;
    const last = i === segments.length - 1;
    const label = UUID.test(seg) ? "Details" : (PATH_LABELS[acc] ?? LABELS[seg] ??BUYER_NAV_ITEMS.find((n) => n.href === acc)?.label ?? decodeURIComponent(seg));
    crumbs.push({ label, href: last ? undefined : (REDIRECT[acc] ?? acc) });
  });
  return crumbs;
}
