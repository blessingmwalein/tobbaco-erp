import {
  BarChart3,
  Boxes,
  Building2,
  ClipboardCheck,
  ClipboardList,
  Factory,
  FileDown,
  FileText,
  History,
  Layers,
  LayoutDashboard,
  PackageOpen,
  PackageSearch,
  Receipt,
  Route,
  ScanBarcode,
  SearchX,
  Settings,
  Tags,
  Truck,
  UserCog,
  Warehouse,
  ArrowLeftRight,
  type LucideIcon,
} from "lucide-react";
import type { BuyerPermission } from "@tobacco/shared";

export interface BuyerNavItem {
  label: string;
  href: string;
  icon: LucideIcon;
  /** Hidden from the sidebar when the signed-in user's role lacks this permission. */
  permission?: BuyerPermission;
  keywords?: string;
}

export interface BuyerNavGroup {
  label: string;
  items: BuyerNavItem[];
}

/** Buyer Portal navigation — mirrors the business workflow, in the client's own words:
 * Flow Disk import → invoice → purchase register → Dispatch To Warehouse (clerk creates and loads the shipment) → In Transit →
 * Stock Management (receive, arrange bales on decks by grade; "Dry Stock" is the client's word for PROCESSED tobacco, not for this) → reconciliation → inventory & traceability →
 * Dispatch to Factory → Processed Warehouses (cartons). */
export const BUYER_NAV_GROUPS: BuyerNavGroup[] = [
  {
    label: "Overview",
    items: [{ label: "Dashboard", href: "/buyer/dashboard", icon: LayoutDashboard, permission: "buyer.dashboard.view" }],
  },
  {
    label: "Purchases",
    items: [
      { label: "Invoices Import", href: "/buyer/imports", icon: FileDown, permission: "buyer.flowdisk.import", keywords: "flow disk invoice upload" },
      { label: "Invoices", href: "/buyer/invoices", icon: Receipt, permission: "buyer.invoices.view", keywords: "invoice financial charges" },
      { label: "Purchase Register", href: "/buyer/purchases", icon: ClipboardList, permission: "buyer.purchases.view" },
    ],
  },
  {
    label: "Operations",
    items: [
      { label: "Dispatch To Warehouse", href: "/buyer/shipments", icon: Truck, permission: "buyer.receiving.view", keywords: "shipment dispatch truck driver load scan arrival" },
      { label: "In Transit", href: "/buyer/shipments/in-transit", icon: Route, permission: "buyer.receiving.view", keywords: "on the road trucks shipments overdue" },
      { label: "Stock Management", href: "/buyer/receiving", icon: ScanBarcode, permission: "buyer.receiving.view", keywords: "receiving scan receive bales decks pallets grades" },
      { label: "Receiving Reconciliation", href: "/buyer/reconciliation", icon: ClipboardCheck, permission: "buyer.receiving.view", keywords: "purchase reconcile close report" },
      { label: "Missing Bales", href: "/buyer/reconciliation/missing", icon: SearchX, permission: "buyer.receiving.view", keywords: "lost shortfall investigate approve not received not dispatched in transit" },
    ],
  },
  {
    label: "Inventory",
    items: [
      { label: "Warehouse Inventory", href: "/buyer/inventory", icon: Boxes, permission: "buyer.warehouse.view", keywords: "stock bales" },
      { label: "Decks & Pallets", href: "/buyer/warehouses/decks", icon: Layers, permission: "buyer.warehouse.view", keywords: "deck pallet grade bay capacity arrange" },
      { label: "Tobacco Components", href: "/buyer/warehouses/components", icon: Tags, permission: "buyer.warehouse.view", keywords: "component lamina fines short stems long stems mixed stem classification" },
      { label: "Warehouse Movements", href: "/buyer/movements", icon: ArrowLeftRight, permission: "buyer.warehouse.view", keywords: "transfer move ledger" },
      { label: "Bale Traceability", href: "/buyer/traceability", icon: PackageSearch, permission: "buyer.traceability.view", keywords: "timeline history barcode" },
    ],
  },
  {
    label: "Factory",
    items: [
      { label: "Dispatch to Factory", href: "/buyer/processing/blends", icon: Factory, permission: "buyer.processing.view", keywords: "processing blend recipe grade picking instructions send bales factory" },
      { label: "Dispatch History", href: "/buyer/processing/dispatches", icon: FileText, permission: "buyer.processing.view", keywords: "factory dispatch note sent" },
      { label: "Processing Companies", href: "/buyer/processing/companies", icon: Building2, permission: "buyer.processing.view", keywords: "factory processor company" },
      { label: "Processed Tobacco Received", href: "/buyer/processing/receipts", icon: PackageOpen, permission: "buyer.processing.view", keywords: "cartons returned back from factory receive labels scan" },
      { label: "Processing Reconciliation", href: "/buyer/processing/reconciliation", icon: ClipboardCheck, permission: "buyer.processing.view", keywords: "sent returned loss yield mass cartons close dispatch" },
      { label: "Processed Warehouses", href: "/buyer/processing/warehouses", icon: Warehouse, permission: "buyer.processing.view", keywords: "cartons processed tobacco stock" },
    ],
  },
  {
    label: "Reports",
    items: [
      { label: "Purchase Reports", href: "/buyer/reports/purchases", icon: BarChart3, permission: "buyer.reports.view" },
      { label: "Receiving Reports", href: "/buyer/reports/receiving", icon: BarChart3, permission: "buyer.reports.view" },
      { label: "Inventory Reports", href: "/buyer/reports/inventory", icon: BarChart3, permission: "buyer.reports.view" },
      { label: "Processing Reports", href: "/buyer/reports/processing", icon: BarChart3, permission: "buyer.reports.view" },
    ],
  },
  {
    label: "Administration",
    items: [
      { label: "Buyer Users", href: "/buyer/admin/users", icon: UserCog, permission: "buyer.users.manage" },
      { label: "Company Profile", href: "/buyer/admin/company", icon: Building2, permission: "buyer.company.manage" },
      { label: "Audit History", href: "/buyer/admin/audit", icon: History, permission: "buyer.audit.view" },
      { label: "Account Settings", href: "/buyer/account", icon: Settings },
    ],
  },
];

export const BUYER_NAV_ITEMS: BuyerNavItem[] = BUYER_NAV_GROUPS.flatMap((g) => g.items);

/**
 * Active when the path is the item or inside it — but a more specific sibling wins
 * (e.g. /buyer/shipments/in-transit highlights "In Transit", not "Dispatch To Warehouse").
 */
export function isBuyerNavActive(pathname: string, href: string): boolean {
  const within = (base: string) => pathname === base || pathname.startsWith(`${base}/`);
  if (!within(href)) return false;
  return !BUYER_NAV_ITEMS.some((other) => other.href !== href && other.href.startsWith(`${href}/`) && within(other.href));
}
