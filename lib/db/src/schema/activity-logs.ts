import { pgTable, text, serial, timestamp, integer, pgEnum } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const activityEntityTypeEnum = pgEnum("activity_entity_type", [
  "resident",
  "vehicle",
  "credential",
  "policy",
]);

export const activityActionEnum = pgEnum("activity_action", [
  "created",
  "updated",
  "deleted",
  "synced",
  "sync_failed",
  "policy_assigned",
  "policy_removed",
  "archived",
  "unarchived",
]);

export const activityStatusEnum = pgEnum("activity_status", ["success", "error", "info"]);

export const activityLogsTable = pgTable("activity_logs", {
  id: serial("id").primaryKey(),
  entityType: activityEntityTypeEnum("entity_type").notNull(),
  entityId: integer("entity_id").notNull(),
  entityName: text("entity_name").notNull(),
  action: activityActionEnum("action").notNull(),
  status: activityStatusEnum("status").notNull().default("info"),
  message: text("message"),
  performedBy: text("performed_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const insertActivityLogSchema = createInsertSchema(activityLogsTable).omit({
  id: true,
  createdAt: true,
});

export type InsertActivityLog = z.infer<typeof insertActivityLogSchema>;
export type ActivityLog = typeof activityLogsTable.$inferSelect;
