import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";

export interface ConsoleJobProgress {
  siteId: number;
  siteName: string;
  siteSlug: string;
  total: number;
  completed: number;
  succeeded: number;
  failed: number;
  skipped: number;
  status: "waiting" | "running" | "completed" | "stopped";
  currentResident: string | null;
  lastError: string | null;
}

export interface BulkSyncProgress {
  id?: string;
  running: boolean;
  total: number;
  completed: number;
  succeeded: number;
  failed: number;
  force?: boolean;
  alreadySynced?: boolean;
  startedAt?: string;
  finishedAt?: string;
  status?: "running" | "completed" | "stopped" | "failed";
  stopRequested?: boolean;
  sites?: ConsoleJobProgress[];
}

/** Displays the actual push job only. Never initiates inventory or verification reads. */
export function ConsoleSyncProgress({
  siteId,
  job,
  unavailable,
}: {
  siteId: number;
  job?: BulkSyncProgress;
  unavailable: boolean;
}) {
  const progress = job?.sites?.find((site) => site.siteId === siteId);
  if (unavailable) {
    return <p role="alert" className="rounded-md border border-amber-300 p-3 text-sm text-amber-800 dark:text-amber-300">Progress updates unavailable. Retrying automatically; this does not mean the sync failed.</p>;
  }
  if (!progress) {
    return (
      <div className="space-y-2 rounded-md border p-3" data-testid={`console-progress-${siteId}`}>
        <Badge variant="secondary">{job?.running ? "Not in this sync" : "Idle"}</Badge>
        <p className="text-xs text-muted-foreground">
          {job?.id && job.sites?.length
            ? "This console was not included in the latest sync."
            : "No per-console run is available. Start a sync to track its progress here."}
        </p>
      </div>
    );
  }
  const hasIssues = progress.failed > 0 || progress.skipped > 0;
  const status = job?.stopRequested && job.running && progress.status !== "completed"
    ? "Stopping…"
    : progress.status === "completed"
      ? hasIssues ? "Finished with issues" : "Completed"
      : progress.status === "stopped"
        ? "Stopped"
        : progress.status === "running" ? "Syncing" : "Waiting";
  const percentage = progress.total > 0
    ? Math.min(100, Math.round(progress.completed / progress.total * 100))
    : 0;

  return (
    <div className="space-y-3" data-testid={`console-progress-${siteId}`} aria-label="Actual sync job progress">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Badge variant={hasIssues ? "outline" : "secondary"}>{status}</Badge>
        <span className="text-sm font-medium tabular-nums">{progress.completed} / {progress.total} processed</span>
      </div>
      <Progress value={percentage} className="h-2" aria-label={`${percentage}% of this console's sync job processed`} />
      <div className="grid grid-cols-3 gap-2 text-center text-xs">
        <div><p className="text-lg font-semibold text-green-700 dark:text-green-400">{progress.succeeded}</p>Successful</div>
        <div><p className="text-lg font-semibold text-destructive">{progress.failed}</p>Failed</div>
        <div><p className="text-lg font-semibold">{Math.max(0, progress.total - progress.completed)}</p>Remaining</div>
      </div>
      {progress.skipped > 0 && <p className="text-xs text-amber-700 dark:text-amber-300">{progress.skipped} not attempted — blocked before sending to this console.</p>}
      {progress.currentResident && <p className="text-xs text-muted-foreground break-words">Currently syncing: <span className="font-medium text-foreground">{progress.currentResident}</span></p>}
      {progress.lastError && (
        <details className="text-xs text-destructive">
          <summary className="cursor-pointer">Last sync issue</summary>
          <p className="mt-2 break-words [overflow-wrap:anywhere]">{progress.lastError}</p>
        </details>
      )}
      <p className="text-[11px] text-muted-foreground">
        {job?.running ? "Updates every 3 seconds from the actual sync job." : "Results of the latest sync job available on this server."}
        {job?.finishedAt && ` Finished ${new Date(job.finishedAt).toLocaleString()}.`}
      </p>
    </div>
  );
}