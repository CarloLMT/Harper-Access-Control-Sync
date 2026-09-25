import { pgTable, text, integer, jsonb, timestamp, primaryKey } from "drizzle-orm/pg-core";
import { residentsTable } from "./residents";

// Protected review/audit documents. Routes never return private plan snapshots.
export const duplicateDocumentsTable = pgTable("duplicate_documents", {
  id: text("id").primaryKey(),
  kind: text("kind").notNull(),
  actorId: integer("actor_id").notNull(),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const duplicateDistinctPairsTable = pgTable("duplicate_distinct_pairs", {
  residentLow: integer("resident_low").notNull().references(() => residentsTable.id),
  residentHigh: integer("resident_high").notNull().references(() => residentsTable.id),
  actorId: integer("actor_id").notNull(),
  reason: text("reason").notNull(),
  batchId: text("batch_id").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, t => [primaryKey({ columns: [t.residentLow, t.residentHigh] })]);

// Durable, fail-closed ownership survives a worker crash, unlike advisory locks.
export const duplicateResidentLocksTable = pgTable("duplicate_resident_locks", {
  residentId: integer("resident_id").primaryKey().references(() => residentsTable.id),
  operationId: text("operation_id").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export type DuplicateDocument = typeof duplicateDocumentsTable.$inferSelect;
export type DuplicateDistinctPair = typeof duplicateDistinctPairsTable.$inferSelect;
export type DuplicateResidentLock = typeof duplicateResidentLocksTable.$inferSelect;