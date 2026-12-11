import { index, integer, jsonb, pgTable, serial, text, timestamp } from "drizzle-orm/pg-core";

export interface PossibleDuplicateMatch {
  source: "gate" | "portal";
  name: string;
  matchedOn: ("name" | "email" | "phone")[];
  unifiUserId?: string;
  residentId?: number;
}

/**
 * Review log written while the new-account duplicate check is paused. Each row
 * records a new gate account whose person may already exist on that gate or
 * in the portal. Logging never blocks or changes a sync.
 */
export const possibleDuplicatesTable = pgTable(
  "possible_duplicates",
  {
    id: serial("id").primaryKey(),
    residentId: integer("resident_id").notNull(),
    residentName: text("resident_name").notNull(),
    siteId: integer("site_id").notNull(),
    siteName: text("site_name").notNull(),
    /** The gate account the sync just created. */
    unifiUserId: text("unifi_user_id"),
    matches: jsonb("matches").notNull().$type<PossibleDuplicateMatch[]>(),
    /** Set when the check itself could not finish (e.g. gate search failed). */
    checkError: text("check_error"),
    status: text("status", { enum: ["open", "dismissed"] }).notNull().default("open"),
    reviewedBy: text("reviewed_by"),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("possible_duplicates_status_created_idx").on(t.status, t.createdAt)],
);

export type PossibleDuplicate = typeof possibleDuplicatesTable.$inferSelect;
