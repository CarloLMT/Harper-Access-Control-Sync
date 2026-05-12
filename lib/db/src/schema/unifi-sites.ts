import { pgTable, text, serial, boolean, integer, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const unifiSitesTable = pgTable("unifi_sites", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  host: text("host").notNull(),
  port: integer("port").notNull().default(12445),
  tokenEnvKey: text("token_env_key").notNull(),
  bridgeHost: text("bridge_host"),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
});

export const insertUnifiSiteSchema = createInsertSchema(unifiSitesTable).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type UnifiSite = typeof unifiSitesTable.$inferSelect;
export type InsertUnifiSite = z.infer<typeof insertUnifiSiteSchema>;
