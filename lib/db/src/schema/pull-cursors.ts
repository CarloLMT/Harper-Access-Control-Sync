import { pgTable, serial, integer, text, timestamp, bigint } from "drizzle-orm/pg-core";
import { unifiSitesTable } from "./unifi-sites";

export const pullCursorsTable = pgTable("pull_cursors", {
  id: serial("id").primaryKey(),
  siteId: integer("site_id")
    .notNull()
    .unique()
    .references(() => unifiSitesTable.id, { onDelete: "cascade" }),
  lastEventTimestamp: bigint("last_event_timestamp", { mode: "number" }),
  lastPullAt: timestamp("last_pull_at", { withTimezone: true }),
  totalEventsPulled: integer("total_events_pulled").notNull().default(0),
  lastError: text("last_error"),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

export type PullCursor = typeof pullCursorsTable.$inferSelect;
