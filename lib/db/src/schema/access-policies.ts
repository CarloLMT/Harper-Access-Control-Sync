import { pgTable, text, serial, timestamp, integer, pgEnum, unique } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { residentsTable } from "./residents";

export const locationEnum = pgEnum("policy_location", [
  "main_gate_1",
  "main_gate_2",
  "pool_gate",
  "amenity_a",
  "amenity_b",
  "amenity_c",
  "amenity_d",
  "all_access",
]);

export const accessPoliciesTable = pgTable("access_policies", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  description: text("description"),
  location: locationEnum("location").notNull(),
  unifiPolicyId: text("unifi_policy_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const residentAccessPoliciesTable = pgTable("resident_access_policies", {
  id: serial("id").primaryKey(),
  residentId: integer("resident_id").notNull().references(() => residentsTable.id, { onDelete: "cascade" }),
  policyId: integer("policy_id").notNull().references(() => accessPoliciesTable.id, { onDelete: "cascade" }),
  assignedAt: timestamp("assigned_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [unique().on(t.residentId, t.policyId)]);

export const insertAccessPolicySchema = createInsertSchema(accessPoliciesTable).omit({
  id: true,
  createdAt: true,
});

export const insertResidentAccessPolicySchema = createInsertSchema(residentAccessPoliciesTable).omit({
  id: true,
  assignedAt: true,
});

export type InsertAccessPolicy = z.infer<typeof insertAccessPolicySchema>;
export type AccessPolicy = typeof accessPoliciesTable.$inferSelect;
export type ResidentAccessPolicy = typeof residentAccessPoliciesTable.$inferSelect;
