import { pgTable, serial, integer, text, timestamp, index, unique } from "drizzle-orm/pg-core";
import { residentsTable } from "./residents";
import { unifiSitesTable } from "./unifi-sites";

export const accessEventsTable = pgTable(
  "access_events",
  {
    id: serial("id").primaryKey(),
    siteId: integer("site_id")
      .notNull()
      .references(() => unifiSitesTable.id, { onDelete: "cascade" }),
    // Event IDs are site-scoped on UniFi controllers — use composite key to
    // prevent cross-site collisions from silently dropping events.
    unifiEventId: text("unifi_event_id").notNull(),
    eventTimestamp: timestamp("event_timestamp", { withTimezone: true }).notNull(),
    doorName: text("door_name"),
    doorId: text("door_id"),
    residentId: integer("resident_id").references(() => residentsTable.id, {
      onDelete: "set null",
    }),
    unifiUserId: text("unifi_user_id"),
    actorName: text("actor_name"),
    credentialType: text("credential_type"),
    outcome: text("outcome").notNull().default("unknown"),
    rawPayload: text("raw_payload"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("access_events_site_event_uniq").on(t.siteId, t.unifiEventId),
    index("access_events_site_timestamp_idx").on(t.siteId, t.eventTimestamp),
    index("access_events_resident_idx").on(t.residentId),
    index("access_events_door_idx").on(t.doorId),
  ],
);

export type AccessEvent = typeof accessEventsTable.$inferSelect;
