import { useEffect, useMemo, useRef, useState } from "react";
import { FlaskConical, RotateCw } from "lucide-react";
import { Layout } from "@/components/layout";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { DryRunTable } from "@/components/duplicates/dry-run-table";
import { GroupCompare } from "@/components/duplicates/group-compare";
import { GroupActions } from "@/components/duplicates/group-actions";
import { ReviewPanel } from "@/components/duplicates/review-panel";
import { OperationStatus } from "@/components/duplicates/operation-status";
import { ConfidenceBadge } from "@/components/duplicates/badges";
import { dupKeys, useBatches, useBackupStatus, useBatch, useExecute, useOperations, usePreview, useReport, useReview, useStartBackup } from "@/hooks/use-duplicates";
import { useToast } from "@/hooks/use-toast";
import { dupApi, isDecided, type ReportGroup, type Resolution } from "@/lib/duplicates-api";

// The server selects the current database scan; historical CSV localStorage IDs are ignored.
const newKey = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);

export default function DuplicatesPage() {
  const { toast } = useToast();
  const [batchId, setBatchId] = useState<string | null>(null);
  const [reportId, setReportId] = useState<string | null>(null);
  const [overrides, setOverrides] = useState<Record<string, number>>({});
  const [resolutions, setResolutions] = useState<Record<string, Resolution>>({});
  const [openGroup, setOpenGroup] = useState<string | null>(null);
  const [token, setToken] = useState<{ reviewToken: string; expiresAt: string } | null>(null);

  const qc = useQueryClient();
  const history = useBatches();
  const scan = useMutation({
    mutationFn: dupApi.scan,
    onSuccess: (b, onlyIfMissing) => {
      qc.setQueryData(dupKeys.batch(b.id), b);
      qc.invalidateQueries({ queryKey: dupKeys.batches });
      selectBatch(b.id);
      if (onlyIfMissing && b.latestReportId) setReportId(b.latestReportId);
    },
  });
  const initialized = useRef(false);
  useEffect(() => {
    if (initialized.current) return;
    initialized.current = true;
    scan.mutate(true);
  }, [scan.mutate]);

  const batch = useBatch(batchId);
  const report = useReport(reportId);
  const preview = usePreview(batchId);
  const review = useReview();
  const execute = useExecute();
  const startBackup = useStartBackup();
  const reportReady = report.data?.status === "ready";
  const backupQ = useBackupStatus(reportId, startBackup.isPending, reportReady);
  // Refetch the report once the backup leaves "running" so report.backup matches.
  const prevBackup = useRef<string | undefined>(undefined);
  const refetchReport = useRef(report.refetch); refetchReport.current = report.refetch;
  useEffect(() => {
    const s = backupQ.data?.status;
    if (prevBackup.current === "running" && s && s !== "running") refetchReport.current();
    prevBackup.current = s;
  }, [backupQ.data?.status]);
  const ops = useOperations(reportId);

  // Drop a persisted report that no longer exists or belongs to another batch.
  useEffect(() => {
    if (report.isError || (report.data && batchId && report.data.batchId !== batchId)) setReportId(null);
  }, [report.isError, report.data, batchId]);
  useEffect(() => { if (batch.isError) setBatchId(null); }, [batch.isError]);

  const selectBatch = (id: string) => { setBatchId(id); setReportId(null); setToken(null); setOverrides({}); setResolutions({}); setOpenGroup(null); };
  const rescan = () => {
    setBatchId(null); setReportId(null); setToken(null); setOverrides({}); setResolutions({}); setOpenGroup(null);
    scan.mutate(false);
  };

  const runPreview = () => {
    const bad = Object.entries(resolutions).find(([, r]) => !r.reason.trim());
    if (bad) { toast({ title: `Group ${bad[0]} needs a resolution reason`, variant: "destructive" }); return; }
    preview.mutate({
      primaryIds: Object.keys(overrides).length ? overrides : undefined,
      resolutions: Object.keys(resolutions).length ? resolutions : undefined,
    }, {
      onSuccess: (r) => { setReportId(r.id); setToken(null); },
      onError: (e) => toast({ title: "Dry run failed", description: (e as Error).message, variant: "destructive" }),
    });
  };
  const confirmReview = () => reportId && review.mutate(reportId, {
    onSuccess: setToken,
    onError: (e) => toast({ title: "Review not accepted", description: (e as Error).message, variant: "destructive" }),
  });
  const runBackup = () => reportId && startBackup.mutate(reportId, {
    onSuccess: (b) => toast(b.status === "running" ? { title: "Backup started", description: "Status updates automatically." }
      : b.status === "verified" ? { title: "Backup verified" } : { title: "Backup not verified", description: b.detail ?? undefined, variant: "destructive" }),
    onError: (e) => toast({ title: "Backup request failed", description: (e as Error).message, variant: "destructive" }),
  });
  const run = (body: { group?: string; highOnly?: boolean }) => {
    if (!reportId || !token) return;
    execute.mutate({ reportId, reviewToken: token.reviewToken, idempotencyKey: newKey(), ...body }, {
      onSuccess: (r) => toast({ title: `${r.operations.length} operation(s) recorded`, description: "Track their status below." }),
      onError: (e) => toast({ title: "Execution rejected", description: (e as Error).message, variant: "destructive" }),
    });
  };

  const backup = backupQ.data ?? report.data?.backup ?? { status: "not_started" };
  const batchDisp = useMemo(() => Object.fromEntries((batch.data?.groups ?? []).map((g) => [g.group, g.disposition])), [batch.data]);
  const current = report.data?.groups.find((g) => g.group === openGroup);
  const pendingEdits = useMemo(() => {
    if (!report.data || !reportReady) return false;
    const dispChanged = report.data.groups.some((g) => (batchDisp[g.group] ?? "review") !== (g.disposition ?? "review"));
    return dispChanged || report.data.groups.some((g) => (overrides[g.group] !== undefined && overrides[g.group] !== g.primaryId)) || Object.keys(resolutions).length > 0 && preview.data?.id !== reportId;
  }, [overrides, resolutions, report.data, batchDisp, preview.data, reportId]);

  const mergeBlock = (g: ReportGroup) =>
    !reportReady ? "dry run is not ready"
    : isDecided(batchDisp[g.group]) ? `marked ${batchDisp[g.group]!.replace(/_/g, " ")}`
    : pendingEdits ? "edits pending; run a new dry run"
    : backup.status !== "verified" ? "backup is not verified"
    : !token ? "confirm review of the dry run first"
    : g.primaryId == null ? "no primary selected"
    : g.blockers.length ? "blockers remain"
    : g.conflicts.length ? "conflicts remain unresolved" : null;

  const opList = ops.data?.operations ?? [];
  const selectionBusy = scan.isPending || preview.isPending || report.data?.status === "planning" || review.isPending || execute.isPending || startBackup.isPending;

  return (
    <Layout>
      <div className="space-y-6">
        <header>
          <h1 className="text-2xl font-bold tracking-tight">Duplicate residents</h1>
          <p className="text-muted-foreground text-sm max-w-2xl">Review candidate duplicates without removing gate access. Nothing changes until there is a reviewed dry run, a verified backup, and confirmed remote readback.</p>
        </header>

        <div className="grid gap-6 lg:grid-cols-[320px_1fr]">
          <div className="space-y-6">
            <Card>
              <CardHeader><CardTitle className="text-base">Database duplicate scan</CardTitle></CardHeader>
              <CardContent className="space-y-3 text-sm">
                <p className="text-muted-foreground">Scans all profiles in this application's connected database. Archived and merged profiles are excluded. Name-only matches require manual identity review. CSV files are not the data source.</p>
                <Button onClick={rescan} disabled={selectionBusy} data-testid="button-scan-database">{scan.isPending ? "Scanning database…" : "Scan database"}</Button>
                {scan.isError && <Alert variant="destructive"><AlertDescription>{scan.error.message}</AlertDescription></Alert>}
                {batch.data && <div className="space-y-1">
                  <p>Source: {batch.data.source === "database" ? "Database" : "Historical CSV reference"}</p>
                  <p>{new Date(batch.data.createdAt).toLocaleString()}</p>
                  {batch.data.source === "database" && <>
                    <p>{batch.data.totalProfiles} profiles examined · {batch.data.activeProfiles} active</p>
                    <p>{batch.data.archivedProfiles} archived · {batch.data.mergedProfiles} merged · {batch.data.excludedProfiles} excluded total</p>
                    <p>{batch.data.rowCount} candidate profiles · {batch.data.groupCount} groups</p>
                  </>}
                </div>}
                <details><summary className="cursor-pointer">Scan and reference history</summary>
                  {history.isError && <p role="alert">{history.error.message}</p>}
                  <ul className="space-y-2 mt-2">{history.data?.batches.map(b => <li key={b.id}>
                    <button className="text-left underline" onClick={() => selectBatch(b.id)} disabled={selectionBusy}>
                      {b.source === "database" ? "Database scan" : "Historical CSV reference"} · {new Date(b.createdAt).toLocaleString()} · {b.groupCount} groups
                    </button>
                  </li>)}</ul>
                </details>
              </CardContent>
            </Card>
            {report.data && <ReviewPanel report={report.data} backup={backup} backupBusy={startBackup.isPending} onBackup={runBackup}
              token={token} onReview={confirmReview} reviewing={review.isPending} onBulk={() => run({ highOnly: true })} bulking={execute.isPending} />}
          </div>

          <div className="space-y-6 min-w-0">
            {!batchId ? (
              <Card><CardContent className="py-16 text-center text-muted-foreground text-sm">{scan.isPending ? "Scanning the connected database…" : "Scan the database to review candidate groups."}</CardContent></Card>
            ) : batch.isLoading ? (
              <div className="space-y-2">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-12" />)}</div>
            ) : batch.data && (
              <Card>
                <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
                  <CardTitle className="text-base">{batch.data.rowCount} candidate profiles · {batch.data.groupCount} groups</CardTitle>
                  <div className="flex gap-2">
                    <Button size="sm" variant="ghost" onClick={rescan} disabled={selectionBusy} aria-label="Rescan database"><RotateCw className="h-4 w-4" /></Button>
                    <Button size="sm" onClick={runPreview} disabled={preview.isPending || report.data?.status === "planning"} data-testid="button-dry-run"><FlaskConical className="h-4 w-4 mr-2" />{preview.isPending || report.data?.status === "planning" ? "Planning…" : reportId ? "New dry run" : "Run dry run"}</Button>
                  </div>
                </CardHeader>
                <CardContent>
                  {pendingEdits && <p className="text-xs text-amber-700 mb-3" role="status">Decisions, primary choices or resolutions changed since this dry run. Run a new dry run before merging.</p>}
                  {reportId && report.isLoading ? <Skeleton className="h-64" />
                    : report.data ? <DryRunTable groups={report.data.groups} onOpen={setOpenGroup} />
                    : batch.data.groups.length === 0 ? <p className="text-sm text-muted-foreground text-center py-8">No candidate duplicates found in this scan.</p>
                    : (
                      <ul className="divide-y rounded-md border">
                        {batch.data.groups.map((g) => (
                          <li key={g.group} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm" data-testid={`row-batch-group-${g.group}`}>
                            <span className="font-medium w-20">{g.group}</span>
                            <span className="text-xs text-muted-foreground flex-1 min-w-[160px]">
                              {g.rows.map((r) => `#${r.id} ${[r.source?.first_name, r.source?.last_name].filter(Boolean).join(" ")}`.trim()).join(" · ")}
                            </span>
                            {Array.from(new Set(g.rows.map((r) => r.confidence))).map((c) => <ConfidenceBadge key={c} value={c} />)}
                            {isDecided(g.disposition) && <span className="text-xs text-amber-700">{g.disposition!.replace(/_/g, " ")}</span>}
                          </li>
                        ))}
                      </ul>
                    )}
                </CardContent>
              </Card>
            )}

            {reportId && (
              <Card>
                <CardHeader className="flex flex-row items-center justify-between">
                  <CardTitle className="text-base">Merge operations</CardTitle>
                  <Button size="sm" variant="ghost" onClick={() => ops.refetch()} aria-label="Reload operations"><RotateCw className="h-4 w-4" /></Button>
                </CardHeader>
                <CardContent className="space-y-2">
                  {ops.isLoading ? <Skeleton className="h-16" />
                    : ops.isError ? <Alert variant="destructive"><AlertDescription className="flex justify-between items-center gap-2">{(ops.error as Error).message}<Button size="sm" variant="outline" onClick={() => ops.refetch()}>Retry</Button></AlertDescription></Alert>
                    : opList.length === 0 ? <p className="text-sm text-muted-foreground">No merges started from this dry run.</p>
                    : opList.map((o) => <OperationStatus key={o.id} id={o.id} reportId={reportId} />)}
                </CardContent>
              </Card>
            )}
          </div>
        </div>
      </div>

      <Sheet open={!!current} onOpenChange={(o) => !o && setOpenGroup(null)}>
        <SheetContent className="w-full sm:max-w-3xl overflow-y-auto">
          {current && batchId && (
            <>
              <SheetHeader><SheetTitle>Group {current.group}</SheetTitle><SheetDescription>Side-by-side comparison from the current dry run</SheetDescription></SheetHeader>
              <div className="mt-4 space-y-4">
                <GroupCompare g={current} />
                <GroupActions key={current.group} g={current} batchId={batchId} batchDisposition={batchDisp[current.group]}
                  overridePrimary={overrides[current.group]}
                  onOverride={(id) => setOverrides((p) => { const n = { ...p }; if (id === undefined) delete n[current.group]; else n[current.group] = id; return n; })}
                  resolution={resolutions[current.group]}
                  onResolution={(r) => setResolutions((p) => { const n = { ...p }; if (!r) delete n[current.group]; else n[current.group] = r; return n; })}
                  onMerge={() => run({ group: current.group })} mergeDisabledReason={mergeBlock(current)} merging={execute.isPending} />
              </div>
            </>
          )}
        </SheetContent>
      </Sheet>
    </Layout>
  );
}
