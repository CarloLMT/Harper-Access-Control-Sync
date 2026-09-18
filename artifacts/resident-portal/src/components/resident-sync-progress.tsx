import { CheckSquare, RefreshCw, StopCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { ConsoleSyncProgress, type BulkSyncProgress } from "@/components/console-sync-progress";

/** Shows actual push-job results, including the last completed or stopped run. */
export function ResidentSyncProgress({
  job,
  unavailable,
  starting,
  stopping,
  onStop,
}: {
  job?: BulkSyncProgress;
  unavailable: boolean;
  starting: boolean;
  stopping: boolean;
  onStop: () => void;
}) {
  if (!unavailable && !starting && (!job || job.total === 0)) return null;

  const sites = job?.sites ?? [];
  const waitingForStart = starting && !job?.running;
  const status = unavailable ? "Progress unavailable"
    : waitingForStart ? "Starting…"
    : job?.running ? (job.stopRequested || stopping ? "Stopping…" : "Running")
    : job?.status === "stopped" ? "Stopped"
    : job?.status === "failed" ? "Failed"
    : job && (job.failed > 0 || sites.some(site => site.failed > 0 || site.skipped > 0))
      ? "Finished with issues" : "Finished";
  const title = sites.length === 1 && !waitingForStart ? `${sites[0].siteName} Sync` : "Resident Sync";
  const percentage = job && job.total > 0
    ? Math.min(100, Math.round(job.completed / job.total * 100)) : 0;

  return (
    <Card className="border-primary/50 shadow-sm bg-primary/5" data-testid="resident-sync-progress">
      <CardHeader className="pb-3 flex flex-row flex-wrap gap-3 items-center justify-between">
        <CardTitle className="text-lg flex items-center gap-2" aria-live="polite">
          {job?.running || starting
            ? <RefreshCw className="h-5 w-5 text-primary animate-spin" />
            : <CheckSquare className="h-5 w-5 text-primary" />}
          {title} — {status}
        </CardTitle>
        {job?.running && (
          <Button
            variant="destructive"
            size="sm"
            onClick={onStop}
            disabled={unavailable || stopping || job.stopRequested || !job.id}
          >
            <StopCircle className="h-4 w-4 mr-2" />
            {job.stopRequested || stopping ? "Stopping…" : "Stop"}
          </Button>
        )}
      </CardHeader>
      <CardContent className="space-y-4">
        {unavailable ? (
          <p role="alert" className="text-sm text-amber-800 dark:text-amber-300">
            Progress updates unavailable. Retrying automatically; this does not mean the sync failed.
          </p>
        ) : waitingForStart ? (
          <p className="text-sm text-muted-foreground">Starting sync and waiting for current job progress…</p>
        ) : job && (
          <>
            {sites.length !== 1 && (
              <div className="space-y-3" aria-label="Overall resident sync progress">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Badge variant={job.failed > 0 ? "outline" : "secondary"}>{status}</Badge>
                  <span className="text-sm font-medium tabular-nums">{job.completed} / {job.total} processed</span>
                </div>
                <Progress value={percentage} className="h-2" aria-label={`${percentage}% of residents processed`} />
                <div className="grid grid-cols-3 gap-2 text-center text-xs">
                  <div><p className="text-lg font-semibold text-green-700 dark:text-green-400">{job.succeeded}</p>Successful</div>
                  <div><p className="text-lg font-semibold text-destructive">{job.failed}</p>Failed</div>
                  <div><p className="text-lg font-semibold">{Math.max(0, job.total - job.completed)}</p>Remaining</div>
                </div>
                <p className="text-xs text-muted-foreground">
                  Successful means the resident synced to every console targeted for that resident.
                </p>
                {sites.length === 0 && (
                  <p className="text-xs text-muted-foreground">Per-console details are not available for this run.</p>
                )}
              </div>
            )}
            {sites.map(site => (
              <div key={site.siteId} className={sites.length > 1 ? "rounded-md border bg-card/50 p-4 space-y-3" : undefined}>
                {sites.length > 1 && <h3 className="font-semibold text-sm">{site.siteName}</h3>}
                <ConsoleSyncProgress siteId={site.siteId} job={job} unavailable={false} />
              </div>
            ))}
          </>
        )}
      </CardContent>
    </Card>
  );
}