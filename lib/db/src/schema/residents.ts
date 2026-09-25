import { pgTable, text, serial, timestamp, pgEnum, boolean, integer, type AnyPgColumn } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const roleEnum = pgEnum("resident_role", ["resident", "staff", "vendor", "guest"]);
export const syncStatusEnum = pgEnum("sync_status", ["not_synced", "pending", "synced", "error"]);
export const residentSourceEnum = pgEnum("resident_source", ["resisync", "unifi_import"]);

export const residentsTable = pgTable("residents", {
  id: serial("id").primaryKey(),
  firstName: text("first_name").notNull(),
  lastName: text("last_name").notNull(),
  unitNumber: text("unit_number"),
  address: text("address"),
  email: text("email"),
  phone: text("phone"),
  role: roleEnum("role").notNull().default("resident"),
  notes: text("notes"),
  secFirstName: text("sec_first_name"),
  secLastName: text("sec_last_name"),
  secAddress: text("sec_address"),
  secEmail: text("sec_email"),
  secPhone: text("sec_phone"),
  source: residentSourceEnum("source").notNull().default("resisync"),
  unifiUserId: text("unifi_user_id"),
  syncStatus: syncStatusEnum("sync_status").notNull().default("pending"),
  syncError: text("sync_error"),
  syncedAt: timestamp("synced_at", { withTimezone: true }),
  residentType: text("resident_type"),
  selfRegistered: boolean("self_registered").notNull().default(false),
  hasPendingChanges: boolean("has_pending_changes").notNull().default(false),
  leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
  archivedAt: timestamp("archived_at", { withTimezone: true }),
  mergedInto: integer("merged_into").references((): AnyPgColumn => residentsTable.id, { onDelete: "restrict" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
});

export const insertResidentSchema = createInsertSchema(residentsTable).omit({
  id: true,
  mergedInto: true,
  unifiUserId: true,
  syncStatus: true,
  syncError: true,
  syncedAt: true,
  createdAt: true,
  updatedAt: true,
});

export type InsertResident = z.infer<typeof insertResidentSchema>;
export type Resident = typeof residentsTable.$inferSelect;
