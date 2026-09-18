import { index, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";

export const syncSessionsTable = pgTable(
  "sync_sessions",
  {
    id: text("id").primaryKey(),
    status: text("status").notNull(),
    siteSlugs: text("site_slugs").array().notNull().default([]),
    report: jsonb("report").notNull().$type<Record<string, unknown>>(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("sync_sessions_started_at_idx").on(table.startedAt),
    index("sync_sessions_site_slugs_idx").using("gin", table.siteSlugs),
  ],
);

export type SyncSession = typeof syncSessionsTable.$inferSelect;