import { useState, useEffect, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Info, Play, CheckSquare, Search, RefreshCw, StopCircle, AlertTriangle, AlertCircle, Download } from "lucide-react";
import { downloadCatchUpCsv } from "@/lib/catch-up-csv";
import { Layout } from "@/components/layout";
import { 
  useGetEastGateCatchUp, 
  getGetEastGateCatchUpQueryKey, 
  useListSyncBatches, 
  getListSyncBatchesQueryKey, 
  EastGateCatchUpResident, 
  getListResidentsQueryKey, 
  getGetSyncStatusQueryKey 
} from "@workspace/api-client-react";
import { ConsoleSyncProgress, BulkSyncProgress } from "@/components/console-sync-progress";
import { SyncSessionReport } from "@/components/sync-session-report";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { useToast } from "@/hooks/use-toast";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");
const apiPath = (path: string) => `${BASE}${path}`;

export default function EastGateCatchUpPage() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const [batchFilter, setBatchFilter] = useState<string>("all");
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [showConfirm, setShowConfirm] = useState(false);
  const [isStarting, setIsStarting] = useState(false);
  const [jobActive, setJobActive] = useState(false);
  const [acceptedJobId, setAcceptedJobId] = useState<string | null>(null);
  const [uncertaintyLatch, setUncertaintyLatch] = useState(false);
  const [uncertainSince, setUncertainSince] = useState(0);
  const [exporting, setExporting] = useState<"ready" | "review" | null>(null);
  const exportResidentData = async (rows: EastGateCatchUpResident[], category: "ready" | "review") => {
    if (exporting) return;
    setExporting(category);
    try {
      await downloadCatchUpCsv(rows, category);
    } catch (error) {
      toast({ title: "Export failed", description: error instanceof Error ? error.message : "Could not download resident data.", variant: "destructive" });
    } finally {
      setExporting(null);
    }
  };

  const { data: catchUpData, isLoading, isError, refetch, isFetching, dataUpdatedAt } = useGetEastGateCatchUp({
    query: {
      queryKey: getGetEastGateCatchUpQueryKey(),
      refetchInterval: (query) => jobActive ? false : 15_000,
      staleTime: 10_000,
    }
  });

  const { data: batches } = useListSyncBatches({
    query: {
      queryKey: getListSyncBatchesQueryKey(),
      refetchInterval: 60_000,
      staleTime: 30_000,
    }
  });

  const { data: jobProgress, isError: progressUnavailable, dataUpdatedAt: progressUpdatedAt } = useQuery<BulkSyncProgress>({
    queryKey: ["sync-job-progress"],
    queryFn: async ({ signal }) => {
      const res = await fetch(apiPath("/api/sync/residents/progress"), { credentials: "include", signal });
      if (!res.ok) throw new Error("Failed to fetch progress");
      return res.json() as Promise<BulkSyncProgress>;
    },
    refetchInterval: 3000,
    staleTime: 1000,
  });

  const isEastOnlyJob = (job?: BulkSyncProgress) => {
    if (!job || !job.sites) return false;
    return job.sites.length === 1 && job.sites[0].siteSlug === "east-gate-nvr";
  };

  const otherJobRunning = !!jobProgress?.running && !isEastOnlyJob(jobProgress);
  const isDataStale = Date.now() - (dataUpdatedAt || 0) > 30_000 || Date.now() - (progressUpdatedAt || 0) > 10_000;

  useEffect(() => {
    if (jobProgress?.running && isEastOnlyJob(jobProgress) && !jobActive && !otherJobRunning) {
      setJobActive(true);
    }
  }, [jobProgress?.running, jobActive, otherJobRunning]);

  useEffect(() => {
    if (!jobActive) return;
    if (!jobProgress || jobProgress.running) return;
    
    // Ignore old jobs that might flash before the new one is polled
    if (acceptedJobId && jobProgress.id && jobProgress.id !== acceptedJobId) {
      return;
    }

    setJobActive(false);
    queryClient.invalidateQueries({ queryKey: getGetEastGateCatchUpQueryKey() });
    queryClient.invalidateQueries({ queryKey: getListSyncBatchesQueryKey() });
    queryClient.invalidateQueries({ queryKey: getListResidentsQueryKey() });
    queryClient.invalidateQueries({ queryKey: getGetSyncStatusQueryKey() });
    
    if (!jobProgress.id) {
      toast({ title: "Sync progress unavailable", description: "The server no longer has this run." });
    } else if (jobProgress.status === "stopped" || jobProgress.status === "failed") {
      toast({
        title: jobProgress.status === "failed" ? "Sync interrupted by a job error" : "Sync stopped",
        description: `${jobProgress.completed} of ${jobProgress.total} residents processed.`,
        variant: jobProgress.status === "failed" ? "destructive" : "default",
      });
    } else {
      toast({
        title: "Sync finished",
        description: `${jobProgress.succeeded} succeeded · ${jobProgress.failed} failed`,
      });
    }
  }, [jobProgress, jobActive, acceptedJobId, queryClient, toast]);

  const { readyRows, blockedRows } = useMemo(() => {
    if (!catchUpData?.rows) return { readyRows: [], blockedRows: [] };
    
    const lowerSearch = search.toLowerCase();
    const filtered = catchUpData.rows.filter(r => {
      const full = `${r.firstName} ${r.lastName}`.toLowerCase();
      const matchesSearch = 
        full.includes(lowerSearch) || 
        r.id.toString().includes(lowerSearch) ||
        (r.address?.toLowerCase().includes(lowerSearch));
      const matchesBatch = 
        batchFilter === "all" || 
        r.batchId === batchFilter || 
        (batchFilter === "unassigned" && !r.batchId);
      
      return matchesSearch && matchesBatch;
    });
    
    return {
      readyRows: filtered.filter(r => r.eligible),
      blockedRows: filtered.filter(r => !r.eligible)
    };
  }, [catchUpData, search, batchFilter]);

  // Reconcile selected IDs when rows refresh or filter changes
  useEffect(() => {
    if (!catchUpData) return;
    const currentReadyIds = new Set(readyRows.map(r => r.id));
    setSelectedIds(prev => {
      const next = new Set<number>();
      for (const id of prev) {
        if (currentReadyIds.has(id)) next.add(id);
      }
      return next;
    });
  }, [readyRows, catchUpData]);

  const handleToggle = (resident: EastGateCatchUpResident) => {
    if (selectionLocked) return;
    const next = new Set(selectedIds);
    if (next.has(resident.id)) {
      next.delete(resident.id);
      setSelectedIds(next);
      return;
    }
    
    next.add(resident.id);
    setSelectedIds(next);
  };

  const selectAll = () => {
    if (selectionLocked) return;
    setSelectedIds(new Set(readyRows.map(row => row.id)));
  };

  const startCatchUp = async () => {
    if (startDisabled) return;
    setIsStarting(true);
    
    try {
      const res = await fetch(apiPath("/api/sync/residents?siteSlug=east-gate-nvr&catchUp=true"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ residentIds: Array.from(selectedIds) })
      });
      
      if (!res.ok) {
        const error = await res.json().catch(() => null) as { error?: string } | null;
        if (res.status >= 500 || res.status === 408) throw new Error("Start outcome unknown");
        setShowConfirm(false);
        toast({ title: "Sync not started", description: error?.error ?? `Request rejected (${res.status})`, variant: "destructive" });
        void queryClient.invalidateQueries({ queryKey: getGetEastGateCatchUpQueryKey() });
        void queryClient.invalidateQueries({ queryKey: ["sync-job-progress"] });
        return;
      }
      
      const data = await res.json() as BulkSyncProgress & { error?: string, jobId?: string };
      if (data.error) {
        toast({ title: "Sync failed", description: data.error, variant: "destructive" });
        setShowConfirm(false);
        return;
      }
      
      const newJobId = data.jobId || data.id || null;
      if (!newJobId || data.running !== true || data.total !== selectedIds.size) {
        throw new Error("Unexpected start response; outcome unknown");
      }
      await queryClient.cancelQueries({ queryKey: ["sync-job-progress"] });
      setAcceptedJobId(newJobId);
      
      // Seed progress to prevent false completion
      queryClient.setQueryData(["sync-job-progress"], {
        id: newJobId,
        running: true,
        total: data.total || selectedIds.size,
        completed: 0,
        succeeded: 0,
        failed: 0,
        status: "running",
        sites: [{
          siteId: 0, 
          siteSlug: "east-gate-nvr",
          siteName: "East Gate",
          total: data.total || selectedIds.size,
          completed: 0,
          succeeded: 0,
          failed: 0,
          skipped: 0,
          status: "waiting",
          currentResident: null,
          lastError: null
        }]
      } as BulkSyncProgress);
      
      setJobActive(true);
      setShowConfirm(false);
      void queryClient.invalidateQueries({ queryKey: ["sync-job-progress"] });
      toast({ title: "Catch-up sync started", description: "Progress updates every 3 seconds." });
    } catch (err) {
      setUncertaintyLatch(true);
      setUncertainSince(Date.now());
      setShowConfirm(false);
      void queryClient.invalidateQueries({ queryKey: ["sync-job-progress"] });
      void queryClient.invalidateQueries({ queryKey: getGetEastGateCatchUpQueryKey() });
      toast({ title: "Sync outcome unknown", description: "The request may have started a sync. Reconcile progress before retrying.", variant: "destructive" });
    } finally {
      setIsStarting(false);
    }
  };

  const stopSync = async () => {
    if (!jobProgress?.id || !jobProgress.running || !isEastOnlyJob(jobProgress) || progressUnavailable) return;
    try {
      const response = await fetch(apiPath(`/api/sync/residents?jobId=${jobProgress.id}`), { 
        method: "DELETE",
        credentials: "include"
      });
      
      if (response.status === 409) {
         toast({ title: "Job mismatch", description: "The job has changed or finished.", variant: "destructive" });
         return;
      } else if (!response.ok) {
         throw new Error("Could not stop sync");
      }
      queryClient.invalidateQueries({ queryKey: ["sync-job-progress"] });
      toast({ title: "Stopping sync", description: "The current resident will finish before the job stops." });
    } catch {
      toast({ title: "Could not stop sync", variant: "destructive" });
    }
  };

  const selectionLocked = jobActive || !!jobProgress?.running || isStarting || uncertaintyLatch || isLoading || isError || progressUnavailable || isDataStale || !catchUpData?.sitesAvailable;
  const selectedRows = readyRows.filter(row => selectedIds.has(row.id));
  const validSelection = selectedRows.length === selectedIds.size && selectedRows.length > 0;
  const allSelected = readyRows.length > 0 && selectedRows.length === readyRows.length;
  const startDisabled = selectionLocked || !validSelection;
  const canAcknowledge = !jobProgress?.running && !!jobProgress && !progressUnavailable && !isError && !isDataStale && progressUpdatedAt > uncertainSince && dataUpdatedAt > uncertainSince;
  const eastGateSiteId = jobProgress?.sites?.find(s => s.siteSlug === "east-gate-nvr")?.siteId ?? 0;
  const showEastProgress = (jobActive || jobProgress?.running || (jobProgress && isEastOnlyJob(jobProgress))) && !otherJobRunning;

  return (
    <Layout>
      <div className="space-y-6 max-w-7xl mx-auto">
        <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
          <div>
            <h1 className="text-3xl font-bold tracking-tight">East Gate Catch-up</h1>
            <p className="text-muted-foreground mt-2 max-w-3xl">
              Push missing completion records specifically to East Gate without altering West Gate or touching pending approvals.
              A missing status here does not necessarily mean the account is absent on the gate; it may just be unconfirmed.
            </p>
          </div>
          <Button variant="outline" onClick={() => {
            void refetch();
            void queryClient.invalidateQueries({ queryKey: ["sync-job-progress"] });
          }} disabled={isFetching}>
            <RefreshCw className={`h-4 w-4 mr-2 ${isFetching ? "animate-spin" : ""}`} />
            Refresh
          </Button>
        </div>

        {catchUpData?.sitesAvailable === false && (
          <Alert variant="destructive">
            <AlertCircle className="h-4 w-4" />
            <AlertTitle>Sites Unavailable</AlertTitle>
            <AlertDescription>East Gate and West Gate must both be configured and active. Sync is disabled.</AlertDescription>
          </Alert>
        )}

        {isError && (
          <Alert variant="destructive">
            <AlertTriangle className="h-4 w-4" />
            <AlertTitle>Failed to load catch-up data</AlertTitle>
            <AlertDescription>Please check your connection and try again.</AlertDescription>
          </Alert>
        )}

        {progressUnavailable && (
          <Alert variant="destructive">
            <AlertTriangle className="h-4 w-4" />
            <AlertTitle>Sync progress unavailable</AlertTitle>
            <AlertDescription>Sync controls are disabled because the current job could not be confirmed. Use Refresh to reconnect before starting or stopping a sync.</AlertDescription>
          </Alert>
        )}

        {uncertaintyLatch && (
          <Alert variant="destructive" className="bg-destructive/10 border-destructive">
            <AlertTriangle className="h-4 w-4 text-destructive" />
            <AlertTitle>Sync Status Unknown</AlertTitle>
            <AlertDescription className="flex items-center justify-between">
              <span>A network error occurred while starting the sync. Please wait for progress to refresh rather than retrying immediately.</span>
              <Button size="sm" variant="outline" onClick={() => setUncertaintyLatch(false)} disabled={!canAcknowledge}>
                Acknowledge
              </Button>
            </AlertDescription>
          </Alert>
        )}

        {otherJobRunning && (
          <Alert variant="default" className="bg-primary/5 border-primary/20">
            <RefreshCw className="h-4 w-4 text-primary animate-spin" />
            <AlertTitle>Another Sync is Running</AlertTitle>
            <AlertDescription>A bulk sync or plate correction job is currently processing. Catch-up sync is disabled until it finishes.</AlertDescription>
          </Alert>
        )}

        {showEastProgress && (
          <Card className="border-primary/50 shadow-sm bg-primary/5">
            <CardHeader className="pb-3 flex flex-row items-center justify-between">
              <div>
                <CardTitle className="text-lg flex items-center gap-2">
                  {jobProgress?.running ? <RefreshCw className="h-5 w-5 text-primary animate-spin" /> : <CheckSquare className="h-5 w-5 text-primary" />}
                   East Gate Sync {jobProgress?.running
                     ? (jobProgress.stopRequested ? "Stopping…" : "Running")
                     : jobProgress?.status === "stopped" ? "Stopped"
                     : jobProgress?.status === "failed" ? "Failed"
                     : (jobProgress?.failed ?? 0) > 0 ? "Finished with issues" : "Finished"}
                </CardTitle>
              </div>
              <Button 
                variant="destructive" 
                size="sm" 
                onClick={() => void stopSync()} 
                disabled={jobProgress?.stopRequested || !jobProgress?.running || otherJobRunning || progressUnavailable}
              >
                <StopCircle className="h-4 w-4 mr-2" />
                Stop
              </Button>
            </CardHeader>
            <CardContent>
              <ConsoleSyncProgress
                siteId={eastGateSiteId}
                job={jobProgress}
                unavailable={progressUnavailable}
              />
            </CardContent>
          </Card>
        )}

        <SyncSessionReport
          jobId={isEastOnlyJob(jobProgress) ? jobProgress?.id : undefined}
          running={isEastOnlyJob(jobProgress) && jobProgress?.running}
          siteSlug="east-gate-nvr"
          onRetryStarted={(jobId) => {
            setAcceptedJobId(jobId);
            setJobActive(true);
            setSelectedIds(new Set());
            setUncertaintyLatch(false);
          }}
        />

        <div className="flex flex-col md:flex-row gap-4 items-center bg-card p-4 rounded-lg border shadow-sm">
          <div className="relative flex-1 w-full">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              placeholder="Search by name, ID, or address..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="pl-9"
            />
          </div>
          <div className="w-full md:w-64">
            <Select value={batchFilter} onValueChange={setBatchFilter}>
              <SelectTrigger>
                <SelectValue placeholder="Filter by batch" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Batches</SelectItem>
                <SelectItem value="unassigned">Unassigned</SelectItem>
                {batches?.map(b => (
                  <SelectItem key={b.id} value={b.id}>
                    Batch {b.id} ({b.residentCount} res)
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        {isLoading ? (
          <div className="h-48 flex items-center justify-center border rounded-lg bg-card">
            <div className="text-muted-foreground animate-pulse">Loading data...</div>
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <Card className="shadow-sm">
              <CardHeader className="pb-3 flex flex-row flex-wrap gap-3 items-center justify-between border-b">
                <div>
                  <CardTitle className="text-lg">Ready to Sync</CardTitle>
                  <CardDescription>Eligible residents lacking confirmation on East Gate</CardDescription>
                </div>
                <div className="flex items-center gap-2">
                  <Badge variant="secondary" className="text-sm">{readyRows.length} total</Badge>
                  <Button variant="outline" size="sm"
                    disabled={isLoading || isError || readyRows.length === 0 || exporting !== null}
                    onClick={() => void exportResidentData(readyRows, "ready")}
                    aria-label="Download Ready to Sync CSV"
                    title="Export every ready resident matching the current search and batch filter, regardless of selection"
                    data-testid="download-ready-csv">
                    <Download className="h-4 w-4 mr-2" /> {exporting === "ready" ? "Exporting…" : "Resident CSV"}
                  </Button>
                </div>
              </CardHeader>
              <CardContent className="p-0">
                <div className="p-4 bg-muted/30 border-b flex flex-wrap gap-3 justify-between items-center">
                  <div className="text-sm text-muted-foreground">
                    <span className="font-medium text-foreground">{selectedIds.size}</span> of {readyRows.length} selected
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button variant="outline" size="sm" onClick={selectAll} disabled={allSelected || readyRows.length === 0 || selectionLocked}>
                      <CheckSquare className="h-4 w-4 mr-2" />
                      Select All
                    </Button>
                    {selectedIds.size > 0 && (
                      <Button variant="outline" size="sm" onClick={() => setSelectedIds(new Set())} disabled={selectionLocked}>
                        Clear
                      </Button>
                    )}
                    <Button 
                      size="sm" 
                      onClick={() => setShowConfirm(true)} 
                      disabled={startDisabled}
                    >
                      <Play className="h-4 w-4 mr-2" />
                      Start ({selectedIds.size})
                    </Button>
                  </div>
                </div>
                <p className="px-4 py-2 text-xs text-muted-foreground border-b">
                  CSV exports all matching residents in one file: names, addresses, contact details, PINs, plates, and credentials. Checkbox selection does not limit the export. Contains sensitive access information.
                </p>
                <ScrollArea className="h-[500px]">
                  {isError ? (
                    <div className="p-8 text-center text-destructive">Failed to load residents.</div>
                  ) : readyRows.length === 0 ? (
                    <div className="p-8 text-center text-muted-foreground">
                      No ready residents match the current filters.
                    </div>
                  ) : (
                    <Table>
                      <TableHeader className="sticky top-0 bg-card z-10 shadow-sm">
                        <TableRow>
                          <TableHead className="w-[50px]"></TableHead>
                          <TableHead>Resident</TableHead>
                          <TableHead>Address</TableHead>
                          <TableHead>Batch / Status</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {readyRows.map(row => (
                          <TableRow 
                            key={row.id} 
                            className={`cursor-pointer ${selectedIds.has(row.id) ? 'bg-primary/5' : ''}`}
                            onClick={() => handleToggle(row)}
                          >
                            <TableCell>
                              <Checkbox 
                                checked={selectedIds.has(row.id)} 
                                onCheckedChange={() => handleToggle(row)}
                                onClick={e => e.stopPropagation()}
                                disabled={selectionLocked}
                                aria-label={`Select ${row.firstName} ${row.lastName}`}
                              />
                            </TableCell>
                            <TableCell>
                              <div className="font-medium">{row.firstName} {row.lastName}</div>
                              <div className="text-xs text-muted-foreground">ID: {row.id}</div>
                            </TableCell>
                            <TableCell className="text-sm">{row.address || <span className="text-muted-foreground italic">None</span>}</TableCell>
                            <TableCell>
                              <div className="text-sm truncate max-w-[150px]" title={row.batchId || "Unassigned"}>
                                {row.batchId ? <span className="text-muted-foreground font-mono">Batch {row.batchId}</span> : <span className="text-muted-foreground">Unassigned</span>}
                              </div>
                              <div className="text-xs text-amber-600 truncate max-w-[150px]" title={row.eastError || row.eastStatus}>
                                {row.eastError || row.eastStatus}
                              </div>
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  )}
                </ScrollArea>
              </CardContent>
            </Card>

            <Card className="shadow-sm border-amber-200">
              <CardHeader className="pb-3 flex flex-row flex-wrap gap-3 items-center justify-between border-b bg-amber-50/50 dark:bg-amber-950/20">
                <div>
                  <CardTitle className="text-lg text-amber-800 dark:text-amber-500">Review Required</CardTitle>
                  <CardDescription>Residents blocked from syncing to East Gate</CardDescription>
                </div>
                <div className="flex items-center gap-2">
                  <Badge variant="outline" className="text-sm border-amber-300 text-amber-800 dark:text-amber-500">
                    {blockedRows.length} total
                  </Badge>
                  <Button variant="outline" size="sm"
                    disabled={isLoading || isError || blockedRows.length === 0 || exporting !== null}
                    onClick={() => void exportResidentData(blockedRows, "review")}
                    aria-label="Download Review Required CSV"
                    title="Export every review-required resident matching the current search and batch filter"
                    data-testid="download-review-csv">
                    <Download className="h-4 w-4 mr-2" /> {exporting === "review" ? "Exporting…" : "Resident CSV"}
                  </Button>
                </div>
              </CardHeader>
              <CardContent className="p-0">
                <div className="p-4 bg-amber-50/30 dark:bg-amber-950/10 border-b flex items-center gap-2 text-sm text-amber-800 dark:text-amber-400">
                  <Info className="h-4 w-4 flex-shrink-0" />
                  CSV exports all matching residents in one file: names, addresses, contact details, PINs, plates, and credentials—not sync errors. Contains sensitive access information.
                </div>
                <ScrollArea className="h-[500px]">
                  {isError ? (
                    <div className="p-8 text-center text-destructive">Failed to load residents.</div>
                  ) : blockedRows.length === 0 ? (
                    <div className="p-8 text-center text-muted-foreground">
                      No blocked residents match the current filters.
                    </div>
                  ) : (
                    <Table>
                      <TableHeader className="sticky top-0 bg-card z-10 shadow-sm">
                        <TableRow>
                          <TableHead>Resident</TableHead>
                          <TableHead>Address</TableHead>
                          <TableHead>Reason</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {blockedRows.map(row => (
                          <TableRow key={row.id}>
                            <TableCell>
                              <div className="font-medium">{row.firstName} {row.lastName}</div>
                              <div className="text-xs text-muted-foreground">ID: {row.id}</div>
                            </TableCell>
                            <TableCell className="text-sm">{row.address || <span className="text-muted-foreground italic">None</span>}</TableCell>
                            <TableCell>
                              <Badge variant="destructive" className="font-normal text-xs">{row.blockedReason}</Badge>
                              {row.eastError && <div className="text-xs mt-1 text-muted-foreground line-clamp-1" title={row.eastError}>{row.eastError}</div>}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  )}
                </ScrollArea>
              </CardContent>
            </Card>
          </div>
        )}
      </div>

      <Dialog open={showConfirm} onOpenChange={setShowConfirm}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Confirm East Gate Sync</DialogTitle>
            <DialogDescription>
              You are about to start a catch-up sync for <strong className="text-foreground">{selectedIds.size}</strong> resident{selectedIds.size === 1 ? '' : 's'}.
            </DialogDescription>
          </DialogHeader>
          
          <div className="space-y-4 py-4">
            <Alert variant="default" className="bg-primary/5 border-primary/20">
              <Info className="h-4 w-4 text-primary" />
              <AlertTitle>East Gate ONLY</AlertTitle>
              <AlertDescription>
                This sync will only push to the East Gate NVR. West Gate and any pending approval statuses will remain untouched.
                {" "}Residents are processed one at a time. Individual failures are recorded and the run continues with the next resident. A session report will list who passed, who failed, and anyone not attempted. You can still click Stop.
              </AlertDescription>
            </Alert>
            
            {isDataStale && (
              <Alert variant="destructive">
                <AlertTriangle className="h-4 w-4" />
                <AlertTitle>Stale Data Warning</AlertTitle>
                <AlertDescription>The resident list may be out of date. Please refresh before starting.</AlertDescription>
              </Alert>
            )}
            
            <div className="text-sm space-y-2">
              <p className="font-medium">Selected residents:</p>
              <ul className="list-disc pl-5 space-y-1 max-h-[150px] overflow-y-auto">
                {Array.from(selectedIds).map(id => {
                  const r = readyRows.find(x => x.id === id);
                  return r ? (
                    <li key={id}>{r.firstName} {r.lastName} <span className="text-muted-foreground text-xs ml-1">(ID: {id})</span></li>
                  ) : null;
                })}
              </ul>
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setShowConfirm(false)} disabled={isStarting}>
              Cancel
            </Button>
            <Button onClick={() => void startCatchUp()} disabled={startDisabled}>
              {isStarting ? "Starting..." : "Start Catch-up Sync"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Layout>
  );
}
