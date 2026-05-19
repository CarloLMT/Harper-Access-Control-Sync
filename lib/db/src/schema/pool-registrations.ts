import { pgTable, text, serial, timestamp, integer } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const poolRegistrationsTable = pgTable("pool_registrations", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  cellPhone: text("cell_phone"),
  spouseName: text("spouse_name"),
  spouseCellPhone: text("spouse_cell_phone"),
  streetAddress: text("street_address").notNull(),
  otherPhone: text("other_phone"),
  email1: text("email1").notNull(),
  email2: text("email2"),
  applicantType: text("applicant_type").notNull().default("resident"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const poolAccessPersonsTable = pgTable("pool_access_persons", {
  id: serial("id").primaryKey(),
  poolRegistrationId: integer("pool_registration_id")
    .notNull()
    .references(() => poolRegistrationsTable.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  relationship: text("relationship"),
  age: text("age"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const insertPoolRegistrationSchema = createInsertSchema(poolRegistrationsTable).omit({
  id: true,
  createdAt: true,
});

export const insertPoolAccessPersonSchema = createInsertSchema(poolAccessPersonsTable).omit({
  id: true,
  createdAt: true,
});

export type PoolRegistration = typeof poolRegistrationsTable.$inferSelect;
export type PoolAccessPerson = typeof poolAccessPersonsTable.$inferSelect;
export type InsertPoolRegistration = z.infer<typeof insertPoolRegistrationSchema>;
