import { pgTable, text, serial, timestamp, integer, pgEnum } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { residentsTable } from "./residents";

export const credentialTypeEnum = pgEnum("credential_type", ["pin", "nfc", "mobile_app"]);

export const credentialsTable = pgTable("credentials", {
  id: serial("id").primaryKey(),
  residentId: integer("resident_id").notNull().references(() => residentsTable.id, { onDelete: "cascade" }),
  type: credentialTypeEnum("type").notNull(),
  label: text("label"),
  pinValue: text("pin_value"),
  nfcToken: text("nfc_token"),
  unifiCredentialId: text("unifi_credential_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const insertCredentialSchema = createInsertSchema(credentialsTable).omit({
  id: true,
  unifiCredentialId: true,
  createdAt: true,
});

export type InsertCredential = z.infer<typeof insertCredentialSchema>;
export type Credential = typeof credentialsTable.$inferSelect;
