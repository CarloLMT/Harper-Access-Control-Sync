export interface ImportProgressLike {
  status: "running" | "completed" | "failed";
  phase: "queued" | "profiles" | "enrichment" | "groups" | "complete" | "failed";
  phaseProcessed: number;
  phaseTotal: number;
  profilesCommitted: boolean;
}

const PHASE_LABELS: Record<ImportProgressLike["phase"], string> = {
  queued: "Queued",
  profiles: "Saving resident profiles",
  enrichment: "Saving controller details",
  groups: "Finalizing group memberships",
  complete: "Import complete",
  failed: "Import stopped",
};

export function getImportProgressDisplay(job: ImportProgressLike) {
  const phaseTotal = Math.max(0, job.phaseTotal);
  const phaseProcessed = Math.max(0, Math.min(job.phaseProcessed, phaseTotal || job.phaseProcessed));
  const terminal = job.status !== "running";
  const rawPercent = phaseTotal > 0 ? (phaseProcessed / phaseTotal) * 100 : 0;
  const percent = job.status === "completed" && job.phase === "complete"
    ? 100
    : Math.min(terminal ? rawPercent : 99, rawPercent);

  let detail: string;
  if (!job.profilesCommitted) {
    detail = "Resident profile changes are pending commit. No profiles are reported as saved yet.";
  } else if (job.phase === "enrichment") {
    detail = "Resident profiles are saved. Controller credentials and account details are being added.";
  } else if (job.phase === "groups") {
    detail = "Resident profiles are saved and controller detail attempts have finished. Group memberships are being finalized; any warnings or errors will appear in the final results.";
  } else {
    detail = "Resident profile changes have been committed.";
  }

  return {
    label: PHASE_LABELS[job.phase],
    count: `${phaseProcessed.toLocaleString()} of ${phaseTotal.toLocaleString()}`,
    percent,
    detail,
  };
}

export function formatImportElapsed(startedAt: string, now: number) {
  const started = Date.parse(startedAt);
  if (!Number.isFinite(started) || now <= started) return "0s";
  const totalSeconds = Math.floor((now - started) / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return minutes > 0 ? `${minutes}m ${seconds}s` : `${seconds}s`;
}

export function formatTimeSinceUpdate(updatedAt: string, now: number) {
  const updated = Date.parse(updatedAt);
  if (!Number.isFinite(updated)) return null;
  const seconds = Math.max(0, Math.floor((now - updated) / 1000));
  if (seconds < 15) return "Progress updated recently.";
  if (seconds < 60) return `No new progress for ${seconds}s. The current background step may be taking longer than usual.`;
  const minutes = Math.floor(seconds / 60);
  return `No new progress for ${minutes}m. The background job may still be working; this page will keep checking.`;
}