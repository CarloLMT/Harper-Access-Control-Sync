import { pgTable, integer, text, timestamp, primaryKey, uniqueIndex } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";

// Deliberately independent of legacy rows: introducing this table never picks
// a winner or fails a schema deployment because legacy links conflict.
export const syncAccountClaimsTable = pgTable("sync_account_claims", {
  siteId: integer("site_id").notNull(),
  unifiUserId: text("unifi_user_id").notNull(),
  residentId: integer("resident_id").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.siteId, t.unifiUserId] })]);

// No cascading delete: deleting/archiving a profile must not erase an uncertain
// remote POST or permit reassignment of its controller identity.
export const syncCreationAttemptsTable = pgTable("sync_creation_attempts", {
  siteId: integer("site_id").notNull(),
  residentId: integer("resident_id").notNull(),
  fingerprint: text("fingerprint").notNull(),
  identityKeys: text("identity_keys").array().notNull(),
  omittedEmailHash: text("omitted_email_hash"),
  state: text("state", { enum: ["pending", "unknown", "confirmed"] }).notNull(),
  unifiUserId: text("unifi_user_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  primaryKey({ columns: [t.siteId, t.residentId] }),
  uniqueIndex("sync_creation_site_fingerprint_unique").on(t.siteId, t.fingerprint),
]);

export const insertSyncAccountClaimSchema = createInsertSchema(syncAccountClaimsTable);
export const insertSyncCreationAttemptSchema = createInsertSchema(syncCreationAttemptsTable);
export type SyncCreationAttempt = typeof syncCreationAttemptsTable.$inferSelect;
export type SyncAccountClaim = typeof syncAccountClaimsTable.$inferSelect;