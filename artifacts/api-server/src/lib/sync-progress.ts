export type SyncProgressSiteStatus = "waiting" | "running" | "completed" | "stopped";

export interface SyncProgressSite {
  siteId: number;
  siteName: string;
  siteSlug: string;
  total: number;
  completed: number;
  succeeded: number;
  failed: number;
  skipped: number;
  status: SyncProgressSiteStatus;
  currentResident: string | null;
  lastError: string | null;
}

export interface SyncProgressSiteOutcome {
  siteId: number;
  success: boolean;
  message: string;
}

export function createSyncProgressTracker(
  sites: SyncProgressSite[],
): {
  start: (siteId: number, residentName: string) => void;
  complete: (residentId: number, outcome: SyncProgressSiteOutcome) => void;
  skip: (residentId: number, siteId: number, reason: string) => void;
  finalize: () => void;
} {
  const terminalAttempts = new Set<string>();
  const keyFor = (residentId: number, siteId: number): string => `${residentId}:${siteId}`;
  const findSite = (siteId: number): SyncProgressSite | undefined =>
    sites.find((site) => site.siteId === siteId);

  return {
    start(siteId, residentName) {
      const site = findSite(siteId);
      if (!site) return;
      site.status = "running";
      site.currentResident = residentName;
    },
    complete(residentId, outcome) {
      const site = findSite(outcome.siteId);
      const attemptKey = keyFor(residentId, outcome.siteId);
      if (!site || terminalAttempts.has(attemptKey)) return;
      terminalAttempts.add(attemptKey);
      site.completed++;
      site.currentResident = null;
      if (outcome.success) {
        site.succeeded++;
      } else {
        site.failed++;
        site.lastError = outcome.message;
      }
    },
    skip(residentId, siteId, reason) {
      const site = findSite(siteId);
      const attemptKey = keyFor(residentId, siteId);
      if (!site || terminalAttempts.has(attemptKey)) return;
      terminalAttempts.add(attemptKey);
      site.completed++;
      site.skipped++;
      site.currentResident = null;
      site.lastError = reason;
    },
    finalize() {
      for (const site of sites) {
        site.currentResident = null;
        site.status = site.completed >= site.total ? "completed" : "stopped";
      }
    },
  };
}

/**
 * Aggregate only the outcomes returned for the sites targeted by this run.
 * The resident-level result can intentionally be false when an untargeted
 * active site is unhealthy.
 */
export function targetedSiteSyncSucceeded(
  targetSiteIds: number[],
  outcomes: SyncProgressSiteOutcome[],
): boolean {
  return outcomes.length === targetSiteIds.length
    && targetSiteIds.every((siteId) => outcomes.some((outcome) => outcome.siteId === siteId && outcome.success));
}