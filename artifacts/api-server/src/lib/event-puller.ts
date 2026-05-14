/**
 * Event Puller — pulls access events from all active UniFi sites on a schedule.
 *
 * Runs immediately on server startup, then every 15 minutes.
 * Uses pull_cursors to track the last event timestamp per site so each run
 * only fetches new events (no duplicates).
 *
 * Events are stored in access_events with a UNIQUE constraint on unifi_event_id
 * so concurrent/overlapping pulls are safe.
 */

import { eq, and, inArray } from "drizzle-orm";
import { db, unifiSitesTable, pullCursorsTable, accessEventsTable, residentUnifiAccountsTable } from "@workspace/db";
import { createSiteClient, type UnifiAccessEvent } from "./unifi";
import { logger } from "./logger";

const PULL_INTERVAL_MS = 15 * 60 * 1000; // 15 minutes
const PAGE_SIZE = 500;

// ─── Parse credential type ────────────────────────────────────────────────────

function parseCredentialType(raw?: string): string {
  if (!raw) return "unknown";
  const lower = raw.toLowerCase();
  if (lower.includes("nfc") || lower.includes("card")) return "nfc";
  if (lower.includes("pin")) return "pin";
  if (lower.includes("mobile") || lower.includes("bluetooth") || lower.includes("qr")) return "mobile";
  if (lower.includes("lpr") || lower.includes("license") || lower.includes("plate")) return "lpr";
  return lower;
}

// ─── Parse outcome from UniFi event type string ───────────────────────────────

function parseOutcome(eventType?: string): "granted" | "denied" | "error" | "unknown" {
  if (!eventType) return "unknown";
  const lower = eventType.toLowerCase();
  if (
    lower.includes("unlock") ||
    lower.includes("granted") ||
    lower.includes("open") ||
    lower.includes("success")
  ) {
    return "granted";
  }
  if (
    lower.includes("denied") ||
    lower.includes("reject") ||
    lower.includes("fail") ||
    lower.includes("blocked")
  ) {
    return "denied";
  }
  if (lower.includes("error") || lower.includes("fault") || lower.includes("alarm")) {
    return "error";
  }
  return "unknown";
}

// ─── Pull events for a single site ───────────────────────────────────────────

async function pullEventsForSite(
  siteId: number,
  siteSlug: string,
  token: string,
  bridgeHost: string | null,
): Promise<{ pulled: number; error?: string }> {
  // Load or initialise the cursor for this site
  const [cursor] = await db
    .select()
    .from(pullCursorsTable)
    .where(eq(pullCursorsTable.siteId, siteId));

  const sinceMs = cursor?.lastEventTimestamp ?? undefined;

  logger.info({ siteSlug, sinceMs }, "Pulling access events from UniFi site");

  const client = createSiteClient(siteSlug, token, bridgeHost ?? undefined);
  let events: UnifiAccessEvent[];
  try {
    events = await client.fetchAccessEvents(sinceMs, PAGE_SIZE);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.warn({ siteSlug, err }, "Failed to fetch access events from site");

    // Update cursor with error
    await db
      .insert(pullCursorsTable)
      .values({ siteId, lastError: message, updatedAt: new Date() })
      .onConflictDoUpdate({
        target: pullCursorsTable.siteId,
        set: { lastError: message, updatedAt: new Date() },
      });

    return { pulled: 0, error: message };
  }

  if (events.length === 0) {
    logger.info({ siteSlug }, "No new events to pull");
    await db
      .insert(pullCursorsTable)
      .values({ siteId, lastPullAt: new Date(), lastError: null, updatedAt: new Date() })
      .onConflictDoUpdate({
        target: pullCursorsTable.siteId,
        set: { lastPullAt: new Date(), lastError: null, updatedAt: new Date() },
      });
    return { pulled: 0 };
  }

  // Build upsert rows
  const rows = events.map((ev) => ({
    siteId,
    unifiEventId: ev.id,
    eventTimestamp: new Date(ev.trigger_time),
    doorName: ev.device_name ?? null,
    doorId: ev.device_id ?? null,
    unifiUserId: ev.actor?.id ?? null,
    actorName: ev.actor?.display_name ?? null,
    credentialType: parseCredentialType(ev.authentication?.type),
    outcome: parseOutcome(ev.type),
    rawPayload: JSON.stringify(ev),
  }));

  // Upsert — skip duplicates (ON CONFLICT DO NOTHING via ignoreDuplicates)
  let inserted = 0;
  for (const row of rows) {
    try {
      const result = await db
        .insert(accessEventsTable)
        .values(row)
        .onConflictDoNothing({ target: accessEventsTable.unifiEventId });
      inserted += result.rowCount ?? 0;
    } catch {
      // Silently ignore individual row conflicts
    }
  }

  // Resident matching — populate resident_id where unifi_user_id matches an account row
  const unifiUserIds = [...new Set(rows.map((r) => r.unifiUserId).filter((id): id is string => !!id))];
  if (unifiUserIds.length > 0) {
    const accounts = await db
      .select({
        siteId: residentUnifiAccountsTable.siteId,
        residentId: residentUnifiAccountsTable.residentId,
        unifiUserId: residentUnifiAccountsTable.unifiUserId,
      })
      .from(residentUnifiAccountsTable)
      .where(
        and(
          eq(residentUnifiAccountsTable.siteId, siteId),
          inArray(residentUnifiAccountsTable.unifiUserId, unifiUserIds),
        ),
      );

    const userIdToResidentId = new Map(
      accounts
        .filter((a) => a.unifiUserId !== null)
        .map((a) => [a.unifiUserId!, a.residentId]),
    );

    // Update events that have a matching resident
    for (const [unifiUserId, residentId] of userIdToResidentId) {
      await db
        .update(accessEventsTable)
        .set({ residentId })
        .where(
          and(
            eq(accessEventsTable.siteId, siteId),
            eq(accessEventsTable.unifiUserId, unifiUserId),
          ),
        );
    }
  }

  // Advance cursor to the max trigger_time seen in this batch
  const maxTimestamp = Math.max(...events.map((e) => e.trigger_time));
  const prevTotal = cursor?.totalEventsPulled ?? 0;

  await db
    .insert(pullCursorsTable)
    .values({
      siteId,
      lastEventTimestamp: maxTimestamp,
      lastPullAt: new Date(),
      totalEventsPulled: prevTotal + inserted,
      lastError: null,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: pullCursorsTable.siteId,
      set: {
        lastEventTimestamp: maxTimestamp,
        lastPullAt: new Date(),
        totalEventsPulled: prevTotal + inserted,
        lastError: null,
        updatedAt: new Date(),
      },
    });

  logger.info({ siteSlug, fetched: events.length, inserted }, "Access event pull complete");
  return { pulled: inserted };
}

// ─── Run a full pull cycle across all active sites ────────────────────────────

export async function runPullCycle(): Promise<void> {
  logger.info("Running access event pull cycle");

  const sites = await db
    .select()
    .from(unifiSitesTable)
    .where(eq(unifiSitesTable.isActive, true));

  await Promise.allSettled(
    sites.map(async (site) => {
      const token = process.env[site.tokenEnvKey];
      if (!token) {
        logger.debug({ siteSlug: site.slug }, "No token configured for site — skipping event pull");
        return;
      }
      try {
        await pullEventsForSite(site.id, site.slug, token, site.bridgeHost ?? null);
      } catch (err) {
        logger.error({ siteSlug: site.slug, err }, "Unexpected error pulling events for site");
      }
    }),
  );
}

// ─── Start the scheduled puller ───────────────────────────────────────────────

let started = false;

export function startEventPuller(): void {
  if (started) return;
  started = true;

  // Run immediately, then every 15 minutes
  void runPullCycle();
  setInterval(() => { void runPullCycle(); }, PULL_INTERVAL_MS);

  logger.info({ intervalMs: PULL_INTERVAL_MS }, "Access event puller started");
}
