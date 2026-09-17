import { useState, useMemo, useEffect } from "react";
import { Link } from "wouter";
import {
  useGetConsoleVerification,
  getGetConsoleVerificationQueryKey,
  useStartConsoleVerification,
  useGetConsoleVerificationResults,
  getGetConsoleVerificationResultsQueryKey,
  type GetConsoleVerificationResultsParams,
  type ConsoleVerificationSite,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { useToast } from "@/hooks/use-toast";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { UserCheck, AlertCircle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ScrollArea } from "@/components/ui/scroll-area";

function VerificationDetailsDialog({
  site,
  runId,
  open,
  onOpenChange,
  isLatest,
}: {
  site: ConsoleVerificationSite;
  runId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  isLatest: boolean;
}) {
  const params: GetConsoleVerificationResultsParams = useMemo(() => ({ runId }), [runId]);
  
  const { data, isLoading, isError, error, refetch } = useGetConsoleVerificationResults(site.siteId, params, {
    query: { 
      enabled: open, 
      queryKey: getGetConsoleVerificationResultsQueryKey(site.siteId, params),
      refetchInterval: (query) => (query.state.data?.run?.status === "running" ? 3000 : false)
    },
  });

  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [page, setPage] = useState(1);
  const pageSize = 50;

  const results = data?.results || [];
  const run = data?.run;

  const filtered = useMemo(() => {
    return results.filter((r) => {
      const matchSearch =
        r.residentName.toLowerCase().includes(search.toLowerCase()) ||
        r.detail.toLowerCase().includes(search.toLowerCase());
      const matchStatus = statusFilter === "all" || r.status === statusFilter;
      return matchSearch && matchStatus;
    });
  }, [results, search, statusFilter]);

  const paginated = useMemo(() => {
    return filtered.slice(0, page * pageSize);
  }, [filtered, page, pageSize]);

  useEffect(() => {
    if (open) {
      setPage(1);
    }
  }, [open, search, statusFilter]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl max-h-[85vh] flex flex-col" data-testid={`dialog-verification-details-${site.siteSlug}`}>
        <DialogHeader>
          <DialogTitle>
            Verification Results — {site.siteName}
            {!isLatest && <Badge variant="secondary" className="ml-2">Previous Snapshot</Badge>}
          </DialogTitle>
          <DialogDescription>
            {run ? (
              <span>
                Run {run.id.slice(0, 8)} • Started{" "}
                {new Date(run.startedAt).toLocaleString()} • <span className="capitalize">{run.status}</span>
                {run.finishedAt && ` • Finished ${new Date(run.finishedAt).toLocaleTimeString()}`}
              </span>
            ) : isLoading ? (
              "Loading..."
            ) : isError ? (
              <span className="text-destructive">Failed to load results.</span>
            ) : (
              "No run data available."
            )}
          </DialogDescription>
        </DialogHeader>

        {isError && (
          <div className="bg-destructive/10 text-destructive p-4 rounded-md flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm">
              <AlertCircle className="h-4 w-4" />
              <span>Failed to fetch verification results: {(error as any)?.message || "Unknown error"}</span>
            </div>
            <Button variant="outline" size="sm" onClick={() => refetch()}>Retry</Button>
          </div>
        )}

        <div className="flex gap-4 items-center">
          <Input
            placeholder="Search residents..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="flex-1"
          />
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger className="w-[180px]">
              <SelectValue placeholder="Filter status" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Statuses</SelectItem>
              <SelectItem value="verified">Verified</SelectItem>
              <SelectItem value="missing">Missing</SelectItem>
              <SelectItem value="policy_mismatch">Policy Mismatch</SelectItem>
              <SelectItem value="identity_unmatched">Identity Unmatched</SelectItem>
              <SelectItem value="pending_changes">Pending Changes</SelectItem>
              <SelectItem value="unknown">Unknown</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <ScrollArea className="flex-1 -mx-4 px-4 min-h-[300px]" onScrollCapture={(e) => {
          const target = e.currentTarget;
          if (target.scrollHeight - target.scrollTop <= target.clientHeight + 100) {
            if (paginated.length < filtered.length) {
              setPage((p) => p + 1);
            }
          }
        }}>
          {isLoading ? (
            <div className="space-y-2 py-4">
              <Skeleton className="h-12 w-full" />
              <Skeleton className="h-12 w-full" />
              <Skeleton className="h-12 w-full" />
            </div>
          ) : !isError && filtered.length === 0 ? (
            <div className="py-10 text-center text-muted-foreground text-sm">
              No residents found matching filters.
            </div>
          ) : (
            <div className="space-y-2 py-2">
              {paginated.map((r) => (
                <div
                  key={r.residentId}
                  className="flex flex-col sm:flex-row sm:items-center justify-between p-3 bg-muted/30 rounded-lg border"
                >
                  <div className="flex flex-col">
                    <Link href={`/residents/${r.residentId}`} className="font-medium hover:underline">
                      {r.residentName}
                    </Link>
                    <span className="text-xs text-muted-foreground mt-0.5">{r.detail}</span>
                    {r.checkedAt && (
                      <span className="text-[10px] text-muted-foreground mt-1">
                        Checked: {new Date(r.checkedAt).toLocaleTimeString()}
                      </span>
                    )}
                  </div>
                  <div className="mt-2 sm:mt-0 flex items-center gap-2">
                    {r.status === "verified" && (
                      <Badge variant="outline" className="bg-green-50 text-green-700 border-green-200 dark:bg-green-950 dark:text-green-400 dark:border-green-800">
                        Verified
                      </Badge>
                    )}
                    {r.status === "missing" && (
                      <Badge variant="outline" className="bg-red-50 text-red-700 border-red-200 dark:bg-red-950 dark:text-red-400 dark:border-red-800">
                        Missing
                      </Badge>
                    )}
                    {r.status === "policy_mismatch" && (
                      <Badge variant="outline" className="bg-red-50 text-red-700 border-red-200 dark:bg-red-950 dark:text-red-400 dark:border-red-800">
                        Policy Mismatch
                      </Badge>
                    )}
                    {r.status === "identity_unmatched" && (
                      <Badge variant="outline" className="bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950 dark:text-amber-400 dark:border-amber-800">
                        ID Mismatch
                      </Badge>
                    )}
                    {r.status === "pending_changes" && (
                      <Badge variant="outline" className="bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950 dark:text-blue-400 dark:border-blue-800">
                        Pending
                      </Badge>
                    )}
                    {r.status === "unknown" && (
                      <Badge variant="outline" className="bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700">
                        Unknown
                      </Badge>
                    )}
                  </div>
                </div>
              ))}
              {paginated.length < filtered.length && (
                <div className="text-center py-2 text-xs text-muted-foreground">
                  Scroll for more...
                </div>
              )}
            </div>
          )}
        </ScrollArea>
      </DialogContent>
    </Dialog>
  );
}

function VerificationCard({
  site,
  activeScanId,
  jobActive,
}: {
  site: ConsoleVerificationSite;
  activeScanId: string | null;
  jobActive: boolean;
}) {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  
  const startMutation = useStartConsoleVerification();
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const handleStart = async () => {
    try {
      await startMutation.mutateAsync({ siteId: site.siteId });
      queryClient.invalidateQueries({ queryKey: getGetConsoleVerificationQueryKey() });
      toast({ title: `Verification started for ${site.siteName}` });
    } catch (err: any) {
      toast({
        title: "Failed to start verification",
        description: err.message || "Unknown error",
        variant: "destructive",
      });
    }
  };

  const run = site.latestRun;
  const complete = site.lastCompleteRun;
  const isRunning = run?.status === "running";
  const disabled = isRunning || startMutation.isPending || jobActive || !!activeScanId;

  // Never scanned shows Unverified instead of Stale despite site.stale=true
  const isUnverified = !run && !complete;

  const pct = run && run.eligibleTotal > 0 ? (run.processed / run.eligibleTotal) * 100 : 0;
  
  const handleOpenDetails = (id: string) => {
    setSelectedRunId(id);
    setDetailsOpen(true);
  };

  const isLatestRunComplete = complete && run && complete.id === run.id;

  return (
    <Card className="flex flex-col" data-testid={`card-verification-${site.siteSlug}`}>
      <CardHeader className="pb-3">
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <UserCheck className="w-4 h-4 text-muted-foreground shrink-0" />
            <CardTitle className="text-sm font-semibold truncate">{site.siteName}</CardTitle>
          </div>
          {isRunning ? (
            <Badge
              variant="outline"
              className="text-blue-700 bg-blue-50 border-blue-300 dark:text-blue-400 dark:bg-blue-950 dark:border-blue-800 shrink-0 text-[10px] uppercase"
            >
              Running
            </Badge>
          ) : isUnverified ? (
            <Badge
              variant="outline"
              className="text-slate-500 bg-slate-50 border-slate-300 dark:text-slate-400 dark:bg-slate-900 dark:border-slate-800 shrink-0 text-[10px] uppercase"
            >
              Unverified
            </Badge>
          ) : site.stale ? (
            <Badge
              variant="outline"
              className="text-amber-700 bg-amber-50 border-amber-300 dark:text-amber-400 dark:bg-amber-950 dark:border-amber-800 shrink-0 text-[10px] uppercase"
            >
              Stale
            </Badge>
          ) : complete ? (
            <Badge
              variant="outline"
              className="text-green-700 bg-green-50 border-green-300 dark:text-green-400 dark:bg-green-950 dark:border-green-800 shrink-0 text-[10px] uppercase"
            >
              Snapshot current
            </Badge>
          ) : (
            <Badge
              variant="outline"
              className="text-slate-500 bg-slate-50 border-slate-300 dark:text-slate-400 dark:bg-slate-900 dark:border-slate-800 shrink-0 text-[10px] uppercase"
            >
              Unverified
            </Badge>
          )}
        </div>
      </CardHeader>

      <CardContent className="flex-1 space-y-4">
        <div className="space-y-2">
          <div className="flex justify-between text-xs text-muted-foreground font-medium">
            <span>Verification Progress</span>
            {run ? (
              <span>
                {run.phase === "inventory" ? (
                  `${run.inventoryCount} records`
                ) : (
                  `${run.processed} / ${run.eligibleTotal || "?"}`
                )}
              </span>
            ) : (
              <span>—</span>
            )}
          </div>
          {run && (
            <>
              {run.phase === "inventory" ? (
                <Progress value={undefined} className="h-1.5 animate-pulse" />
              ) : (
                <Progress value={pct} className="h-1.5" />
              )}
              <div className="flex justify-between text-[10px] text-muted-foreground mt-1">
                <span className="capitalize">
                  {run.status} {run.phase ? `— ${run.phase}` : ""}
                </span>
                {run.error && (
                  <span className="text-destructive max-w-[150px] truncate" title={run.error}>
                    {run.error}
                  </span>
                )}
              </div>
            </>
          )}
          {!run && <div className="text-xs text-muted-foreground">No recent verification run.</div>}
        </div>

        {run && run.id !== complete?.id && (
          <div className="rounded-md border p-2 text-xs space-y-1">
            <p className="font-medium">Latest attempt — not a complete snapshot</p>
            {run.inventoryComplete ? (
              <p className="text-muted-foreground">
                {run.counts.verified} verified · {run.counts.missing} missing · {run.counts.policyMismatch} policy mismatch · {run.counts.identityUnmatched} identity unmatched · {run.counts.pendingChanges} pending changes · {run.counts.unknown} unknown
              </p>
            ) : (
              <p className="text-muted-foreground">Console inventory is incomplete. Missing residents and access-policy status cannot be determined yet.</p>
            )}
          </div>
        )}

        {complete && (
          <div className="space-y-2 pt-3 border-t">
            <div className="flex justify-between text-xs text-muted-foreground font-medium">
              <span>{run && run.id !== complete.id ? "Previous complete snapshot" : "Verified Coverage"}</span>
              <span className="text-[10px]">
                {complete.lastVerifiedAt
                  ? new Date(complete.lastVerifiedAt).toLocaleString(undefined, {
                      month: "short",
                      day: "numeric",
                      hour: "numeric",
                      minute: "2-digit",
                    })
                  : "Unknown"}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-2 text-center text-xs">
              <div className="bg-slate-50 dark:bg-slate-800/50 p-2 rounded-md border border-slate-100 dark:border-slate-800">
                <div className="text-green-600 dark:text-green-500 font-bold text-lg">
                  {complete.counts.verified} / {complete.eligibleTotal}
                </div>
                <div className="text-muted-foreground text-[10px] uppercase tracking-wider">Verified</div>
              </div>
              <div className="bg-slate-50 dark:bg-slate-800/50 p-2 rounded-md border border-slate-100 dark:border-slate-800">
                <div className="text-destructive font-bold text-lg">
                  {complete.counts.missing +
                    complete.counts.policyMismatch +
                    complete.counts.identityUnmatched}
                </div>
                <div className="text-muted-foreground text-[10px] uppercase tracking-wider">Issues</div>
              </div>
            </div>

            <div className="flex flex-wrap gap-x-2 gap-y-1 text-[10px] text-muted-foreground pt-1">
              {complete.counts.pendingChanges > 0 && (
                <span>{complete.counts.pendingChanges} Pending</span>
              )}
              {complete.counts.missing > 0 && (
                <span className="text-red-600 dark:text-red-400">
                  {complete.counts.missing} Missing
                </span>
              )}
              {complete.counts.policyMismatch > 0 && (
                <span className="text-red-600 dark:text-red-400">
                  {complete.counts.policyMismatch} Policy Mismatch
                </span>
              )}
              {complete.counts.identityUnmatched > 0 && (
                <span className="text-amber-600 dark:text-amber-400">
                  {complete.counts.identityUnmatched} ID Mismatch
                </span>
              )}
              {complete.excludedTotal > 0 && <span>{complete.excludedTotal} Excluded</span>}
            </div>
          </div>
        )}
      </CardContent>

      <div className="p-4 pt-0 flex flex-col gap-2">
        <div className="flex gap-2">
          {complete && !isLatestRunComplete && (
            <Button
              size="sm"
              variant="outline"
              className="flex-1 text-[10px]"
              onClick={() => handleOpenDetails(complete.id)}
              data-testid={`btn-view-complete-${site.siteSlug}`}
            >
              Last Snapshot
            </Button>
          )}
          {run && (
            <Button
              size="sm"
              variant="outline"
              className="flex-1 text-[10px]"
              onClick={() => handleOpenDetails(run.id)}
              data-testid={`btn-view-latest-${site.siteSlug}`}
            >
              Latest Attempt
            </Button>
          )}
        </div>
        <Button 
          size="sm" 
          className="w-full text-xs" 
          onClick={handleStart} 
          disabled={disabled}
          data-testid={`btn-verify-start-${site.siteSlug}`}
        >
          {startMutation.isPending ? "Starting..." : isRunning ? "Verifying..." : "Verify Now"}
        </Button>
      </div>

      {selectedRunId && (
        <VerificationDetailsDialog
          site={site}
          runId={selectedRunId}
          open={detailsOpen}
          onOpenChange={setDetailsOpen}
          isLatest={run?.id === selectedRunId}
        />
      )}
    </Card>
  );
}

export function ConsoleVerificationPanel({ jobActive }: { jobActive: boolean }) {
  const { data, isLoading, isError, error, refetch } = useGetConsoleVerification({
    query: {
      queryKey: getGetConsoleVerificationQueryKey(),
      refetchInterval: (query) => (query.state.data?.activeScanId ? 3000 : 30000),
    },
  });

  if (isLoading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-4 w-48" />
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {[1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-64 rounded-xl" />
          ))}
        </div>
      </div>
    );
  }

  if (isError) {
    return (
      <div className="rounded-lg border border-destructive/30 p-4 space-y-2" role="alert">
        <h2 className="font-semibold">Live console verification unavailable</h2>
        <p className="text-sm text-muted-foreground">{error?.message || "Could not load verification data. Stored sync history below is not live verification."}</p>
        <Button variant="outline" size="sm" onClick={() => void refetch()}>Retry verification data</Button>
      </div>
    );
  }

  if (!data?.sites || data.sites.length === 0) {
    return <p className="rounded-lg border p-4 text-sm text-muted-foreground">No active consoles are configured for verification.</p>;
  }

  return (
    <div className="space-y-4 mb-10" data-testid="panel-console-verification">
      <div className="flex flex-col">
        <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">
          Live Console Verification
        </h2>
        <p className="text-xs text-muted-foreground mt-1 max-w-3xl leading-relaxed">
          Verifies user identity and required site access policy directly against the live controller.
          This is a read-only scan. It does not verify plates, PINs, NFC tokens, or physical entry, and does not alter controller state.
          Excludes inactive legacy sites, archived residents, self-registered awaiting review, and tenants without a current approved lease.
          Snapshots become "Stale" if they are older than 24h or if portal edits have been made since the last verification.
        </p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {data.sites.map((site) => (
          <VerificationCard
            key={site.siteId}
            site={site}
            activeScanId={data.activeScanId}
            jobActive={jobActive}
          />
        ))}
      </div>
    </div>
  );
}
