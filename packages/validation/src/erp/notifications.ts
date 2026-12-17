import { z } from "zod";

/**
 * The bell (internal ERP). A notification is written once, in the transaction of the thing that happened, and is shown to the people
 * whose job it concerns: `audience` is a permission key (empty = every signed-in staff user) and `sellingPointId` a floor (empty = all).
 * Reading is per person. Pure rules and request shapes only; the store is apps/api `erp/notifications`.
 */
export const NOTIFICATION_LEVELS = ["info", "success", "warning", "error"] as const;
export type NotificationLevel = (typeof NOTIFICATION_LEVELS)[number];

/** Older notifications drop out of the bell (they stay in the table and in the audit trail). */
export const NOTIFICATION_WINDOW_DAYS = 30;
/** The most one list call returns — the bell is a recent-activity tray, not a history. */
export const NOTIFICATION_LIST_LIMIT = 100;
const MAX_MARK_AT_ONCE = 500;

export interface NotificationAudience {
  audience: string | null;
  sellingPointId: string | null;
}

export interface NotificationViewer {
  permissions: ReadonlySet<string>;
  /** Empty = works at every selling point. */
  sellingPointIds: readonly string[];
}

/** Whether a notification is for this person: they hold the permission it names and may work at the floor it names. */
export function notificationVisibleTo(n: NotificationAudience, who: NotificationViewer): boolean {
  if (n.audience !== null && !who.permissions.has(n.audience)) return false;
  if (n.sellingPointId !== null && who.sellingPointIds.length > 0 && !who.sellingPointIds.includes(n.sellingPointId)) return false;
  return true;
}

/** Mark some notifications read, or everything this person can see. */
export const markNotificationsReadSchema = z.union([
  z.object({ all: z.literal(true) }).strict(),
  z.object({ ids: z.array(z.string().uuid("Not a valid notification id.")).min(1).max(MAX_MARK_AT_ONCE) }).strict(),
]);
export type MarkNotificationsReadBody = z.infer<typeof markNotificationsReadSchema>;
export { MAX_MARK_AT_ONCE as MAX_NOTIFICATIONS_MARKED };

/** One line of the bell as the server serves it. */
export interface ErpNotificationItem {
  id: string;
  at: string;
  level: NotificationLevel;
  title: string;
  body: string;
  href?: string;
  read: boolean;
}
export interface ErpNotificationList {
  items: ErpNotificationItem[];
  /** How many unread the person has in the window — may be more than `items` shows. */
  unread: number;
}
