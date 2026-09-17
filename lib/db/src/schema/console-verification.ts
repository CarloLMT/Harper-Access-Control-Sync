import {
  boolean,
  integer,
  index,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { residentsTable } from "./residents";
import { unifiSitesTable } from "./unifi-sites";

export const consoleVerificationRunStatusEnum = pgEnum("console_verification_run_status", [
  "running",
  "completed",
  "incomplete",
  "failed",
  "interrupted",
]);
export const consoleVerificationResidentStatusEnum = pgEnum("console_verification_resident_status", [
  "verified",
  "missing",
  "policy_mismatch",
  "identity_unmatched",
  "pending_changes",
  "unknown",
]);

export const consoleVerificationRunsTable = pgTable("console_verification_runs", {
  id: text("id").primaryKey(),
  siteId: integer("site_id").notNull().references(() => unifiSitesTable.id, { onDelete: "cascade" }),
  status: consoleVerificationRunStatusEnum("status").notNull().default("running"),
  phase: text("phase").notNull().default("queued"),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  heartbeatAt: timestamp("heartbeat_at", { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
  lastVerifiedAt: timestamp("last_verified_at", { withTimezone: true }),
  eligibleTotal: integer("eligible_total").notNull().default(0),
  excludedTotal: integer("excluded_total").notNull().default(0),
  processed: integer("processed").notNull().default(0),
  inventoryCount: integer("inventory_count").notNull().default(0),
  inventoryComplete: boolean("inventory_complete").notNull().default(false),
  counts: jsonb("counts").$type<{
    verified: number; missing: number; policyMismatch: number; identityUnmatched: number;
    pendingChanges: number; unknown: number;
  }>().notNull().default(sql`'{"verified":0,"missing":0,"policyMismatch":0,"identityUnmatched":0,"pendingChanges":0,"unknown":0}'::jsonb`),
  error: text("error"),
}, (t) => [
  // A partial unique index is a database-enforced global lock: there can be one
  // running console scan across all application processes and sites.
  uniqueIndex("console_verification_one_running").on(t.status).where(sql`${t.status} = 'running'`),
  index("console_verification_runs_site_started_idx").on(t.siteId, t.startedAt),
]);

export const consoleVerificationResultsTable = pgTable("console_verification_results", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  runId: text("run_id").notNull().references(() => consoleVerificationRunsTable.id, { onDelete: "cascade" }),
  residentId: integer("resident_id").notNull().references(() => residentsTable.id, { onDelete: "cascade" }),
  residentName: text("resident_name").notNull(),
  status: consoleVerificationResidentStatusEnum("status").notNull(),
  detail: text("detail").notNull(),
  checkedAt: timestamp("checked_at", { withTimezone: true }),
}, (t) => [
  uniqueIndex("console_verification_result_once").on(t.runId, t.residentId),
  index("console_verification_results_run_idx").on(t.runId),
]);

export type ConsoleVerificationRun = typeof consoleVerificationRunsTable.$inferSelect;
export type ConsoleVerificationResult = typeof consoleVerificationResultsTable.$inferSelect;