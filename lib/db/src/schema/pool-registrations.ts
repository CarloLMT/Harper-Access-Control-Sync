import { pgTable, text, serial, timestamp, integer, boolean } from "drizzle-orm/pg-core";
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
  waiverSignature: text("waiver_signature"),
  waiverSignedName: text("waiver_signed_name"),
  waiverSignedDate: text("waiver_signed_date"),
  waiverSignedAddress: text("waiver_signed_address"),
  waiverMinorNames: text("waiver_minor_names"),
  waiverMinorRelationship: text("waiver_minor_relationship"),
  waiverInitials: text("waiver_initials"),
  waiverInPerson: boolean("waiver_in_person").notNull().default(false),
  waiverWitnessName: text("waiver_witness_name"),
  waiverWitnessTitle: text("waiver_witness_title"),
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
