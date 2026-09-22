/**
 * Event Puller — pulls access events from all active UniFi sites on a schedule.
 *
 * Runs immediately on server startup, then every 15 minutes.
 * Uses pull_cursors to track the last event timestamp per site so each run
 * only fetches new events.
 *
 * Design invariants:
 * - Cursor only advances AFTER all fetched events are successfully persisted.
 * - Fetch errors are NOT swallowed: they propagate to pull_cursors.last_error.
 * - Pagination loops until the page is smaller than PAGE_SIZE (no silent drops).
 * - ON CONFLICT DO NOTHING handles true duplicates (safe to re-run on overlap).
 */

import { eq, and, inArray, sql } from "drizzle-orm";
import {
  db,
  unifiSitesTable,
  pullCursorsTable,
  accessEventsTable,
  residentUnifiAccountsTable,
} from "@workspace/db";
import { createSiteClient, type UnifiAccessEvent } from "./unifi";
import { logger } from "./logger";
import { runBackgroundOperation } from "./dev-maintenance";

const PULL_INTERVAL_MS = 15 * 60 * 1000; // 15 minutes
const PAGE_SIZE = 200; // keep pages small so a partial failure is easy to retry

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

// ─── Fetch ALL pages since cursor ─────────────────────────────────────────────
// Throws on any fetch/auth/network error so the caller can record it in lastError.

async function fetchAllPages(
  client: ReturnType<typeof createSiteClient>,
  sinceMs: number | undefined,
): Promise<UnifiAccessEvent[]> {
  const allEvents: UnifiAccessEvent[] = [];
  let pageNum = 1;

  while (true) {
    const page = await client.fetchAccessEvents(sinceMs, pageNum, PAGE_SIZE);
    allEvents.push(...page);

    // If we got fewer results than the page size, we've exhausted available events
    if (page.length < PAGE_SIZE) break;

    pageNum++;
  }

  return allEvents;
}

// ─── Pull events for a single site ───────────────────────────────────────────

async function pullEventsForSite(
  siteId: number,
  siteSlug: string,
  token: string,
  bridgeHost: string | null,
): Promise<{ pulled: number }> {
  const [cursor] = await db
    .select()
    .from(pullCursorsTable)
    .where(eq(pullCursorsTable.siteId, siteId));

  const sinceMs = cursor?.lastEventTimestamp ?? undefined;
  const client = createSiteClient(siteSlug, token, bridgeHost ?? undefined);

  logger.info({ siteSlug, sinceMs }, "Pulling access events from UniFi site");

  // Fetch all pages — throws on any error so we record it in lastError rather
  // than silently treating a failed pull as "no new events".
  const events = await fetchAllPages(client, sinceMs);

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

  // Build rows to insert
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

  // Bulk insert — ON CONFLICT DO NOTHING on the composite (site_id, unifi_event_id)
  // key so overlap re-fetches are harmless and cross-site events are never dropped.
  // Non-conflict DB errors propagate so the cursor is NOT advanced past un-persisted rows.
  const result = await db
    .insert(accessEventsTable)
    .values(rows)
    .onConflictDoNothing();
  const inserted = result.rowCount ?? 0;

  // Resident matching — populate resident_id where unifi_user_id matches an account row.
  // Run this AFTER the inserts are committed.
  const unifiUserIds = [...new Set(rows.map((r) => r.unifiUserId).filter((id): id is string => !!id))];
  if (unifiUserIds.length > 0) {
    const accounts = await db
      .select({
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
        .filter((a): a is typeof a & { unifiUserId: string } => a.unifiUserId !== null)
        .map((a) => [a.unifiUserId, a.residentId]),
    );

    if (userIdToResidentId.size > 0) {
      // One update per unifi user — keeps SQL simple, avoids CASE expression complexity
      await Promise.all(
        [...userIdToResidentId.entries()].map(([unifiUserId, residentId]) =>
          db
            .update(accessEventsTable)
            .set({ residentId })
            .where(
              and(
                eq(accessEventsTable.siteId, siteId),
                eq(accessEventsTable.unifiUserId, unifiUserId),
              ),
            ),
        ),
      );
    }
  }

  // Advance cursor only now that all data is safely persisted.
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
        totalEventsPulled: sql`${pullCursorsTable.totalEventsPulled} + ${inserted}`,
        lastError: null,
        updatedAt: new Date(),
      },
    });

  logger.info({ siteSlug, fetched: events.length, inserted }, "Access event pull complete");
  return { pulled: inserted };
}

// ─── Run a full pull cycle across all active sites ────────────────────────────

// Sites whose firmware does not support the /timeline endpoint — detected at
// runtime and suppressed for the lifetime of the process to avoid log spam.
// Pre-seeded from DB on startup so server restarts don't cause a 404 flood.
const eventsUnsupported = new Set<string>();

const UNSUPPORTED_MARKER = "Timeline API not supported on this firmware version";

async function seedUnsupportedFromDb(): Promise<void> {
  try {
    const cursors = await db
      .select({ slug: unifiSitesTable.slug, lastError: pullCursorsTable.lastError })
      .from(pullCursorsTable)
      .innerJoin(unifiSitesTable, eq(pullCursorsTable.siteId, unifiSitesTable.id));
    for (const row of cursors) {
      if (row.lastError === UNSUPPORTED_MARKER) {
        eventsUnsupported.add(row.slug);
        logger.info({ siteSlug: row.slug }, "Timeline API marked unsupported from DB — skipping on startup");
      }
    }
  } catch (err) {
    logger.warn({ err }, "Could not seed eventsUnsupported set from DB");
  }
}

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
      // Skip sites already known to not support the timeline API
      if (eventsUnsupported.has(site.slug)) {
        logger.debug({ siteSlug: site.slug }, "Timeline API unsupported on this firmware — skipping");
        return;
      }
      try {
        await pullEventsForSite(site.id, site.slug, token, site.bridgeHost ?? null);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        // 404 = firmware doesn't support the timeline endpoint (e.g. NVR Access firmware).
        // Mark as unsupported so we stop retrying, record a friendly status, and move on.
        if (message.includes("→ 404:")) {
          eventsUnsupported.add(site.slug);
          logger.info({ siteSlug: site.slug }, "Timeline API not supported on this firmware — disabling event pull for this site");
          await db
            .insert(pullCursorsTable)
            .values({ siteId: site.id, lastError: "Timeline API not supported on this firmware version", updatedAt: new Date() })
            .onConflictDoUpdate({
              target: pullCursorsTable.siteId,
              set: { lastError: "Timeline API not supported on this firmware version", updatedAt: new Date() },
            });
          return;
        }
        // All other errors (connectivity, auth, etc.) — record and warn as before
        logger.warn({ siteSlug: site.slug, err }, "Failed to pull events for site");
        await db
          .insert(pullCursorsTable)
          .values({ siteId: site.id, lastError: message, updatedAt: new Date() })
          .onConflictDoUpdate({
            target: pullCursorsTable.siteId,
            set: { lastError: message, updatedAt: new Date() },
          });
      }
    }),
  );
}

// ─── Start the scheduled puller ───────────────────────────────────────────────

let started = false;

export function startEventPuller(): void {
  if (started) return;
  started = true;

  // Seed known-unsupported sites from DB first, then kick off the first cycle.
  // This prevents a 404 flood on server restart for sites already marked unsupported.
  void runBackgroundOperation("event pull startup cycle", async () => {
    await seedUnsupportedFromDb();
    await runPullCycle();
  }).then(() => {
    setInterval(() => {
      void runBackgroundOperation("event pull cycle", runPullCycle);
    }, PULL_INTERVAL_MS);
  });

  logger.info({ intervalMs: PULL_INTERVAL_MS }, "Access event puller started");
}
