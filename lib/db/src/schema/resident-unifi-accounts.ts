import { pgTable, serial, integer, text, timestamp, unique } from "drizzle-orm/pg-core";
import { residentsTable, syncStatusEnum } from "./residents";
import { unifiSitesTable } from "./unifi-sites";

export const residentUnifiAccountsTable = pgTable("resident_unifi_accounts", {
  id: serial("id").primaryKey(),
  residentId: integer("resident_id").notNull().references(() => residentsTable.id, { onDelete: "cascade" }),
  siteId: integer("site_id").notNull().references(() => unifiSitesTable.id, { onDelete: "cascade" }),
  unifiUserId: text("unifi_user_id"),
  syncStatus: syncStatusEnum("sync_status").notNull().default("not_synced"),
  syncError: text("sync_error"),
  syncedAt: timestamp("synced_at", { withTimezone: true }),
  touchPassSentAt: timestamp("touch_pass_sent_at", { withTimezone: true }),
}, (t) => [unique().on(t.residentId, t.siteId)]);

export type ResidentUnifiAccount = typeof residentUnifiAccountsTable.$inferSelect;
