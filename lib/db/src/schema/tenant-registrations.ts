import { pgTable, text, serial, timestamp, integer } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { residentsTable } from "./residents";

export const tenantRegistrationsTable = pgTable("tenant_registrations", {
  id: serial("id").primaryKey(),
  residentId: integer("resident_id")
    .notNull()
    .references(() => residentsTable.id, { onDelete: "cascade" }),
  landlordName: text("landlord_name"),
  landlordPhone: text("landlord_phone"),
  landlordEmail: text("landlord_email"),
  propertyAddress: text("property_address"),
  leaseStart: text("lease_start"),
  leaseEnd: text("lease_end"),
  notes: text("notes"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const insertTenantRegistrationSchema = createInsertSchema(tenantRegistrationsTable).omit({
  id: true,
  createdAt: true,
});

export type TenantRegistration = typeof tenantRegistrationsTable.$inferSelect;
export type InsertTenantRegistration = z.infer<typeof insertTenantRegistrationSchema>;
