import { index, integer, pgTable, primaryKey, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { residentsTable } from "./residents";

export const syncBatchesTable = pgTable(
  "sync_batches",
  {
    id: text("id").primaryKey(),
    status: text("status").notNull().default("running"),
    siteSlugs: text("site_slugs").array().notNull().default([]),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (table) => [index("sync_batches_created_at_idx").on(table.createdAt)],
);

export const syncBatchMembersTable = pgTable(
  "sync_batch_members",
  {
    batchId: text("batch_id")
      .notNull()
      .references(() => syncBatchesTable.id, { onDelete: "restrict" }),
    residentId: integer("resident_id")
      .notNull()
      .references(() => residentsTable.id, { onDelete: "restrict" }),
    assignedAt: timestamp("assigned_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.batchId, table.residentId] }),
    uniqueIndex("sync_batch_members_resident_unique").on(table.residentId),
    index("sync_batch_members_batch_idx").on(table.batchId),
  ],
);

export type SyncBatch = typeof syncBatchesTable.$inferSelect;
export type SyncBatchMember = typeof syncBatchMembersTable.$inferSelect;