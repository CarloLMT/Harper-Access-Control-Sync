import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Car, Download, RefreshCw, ShieldCheck } from "lucide-react";
import { Layout } from "@/components/layout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { PlatePushTable } from "@/components/plate-push-table";
import { PlatePushRun } from "@/components/plate-push-run";
import { useAuth } from "@/contexts/auth-context";
import { isFutureExpiry } from "@/lib/review-safety";
import { exportPlateRows, filterPlateRows, paginatePlateRows, allFilteredPlateKeys, plateRequest, type PlateList, type PlatePreview, type PlateRun } from "@/lib/plate-push";

export default function PlatePush() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [site, setSite] = useState("East");
  const listKey = ["plate-push", user?.userId, "list", site];
  const progressKey = ["plate-push", user?.userId, "progress"];
  const list = useQuery({ queryKey: listKey, queryFn: ({ signal }) => plateRequest<PlateList>(`?gate=${site}`, undefined, signal), refetchInterval: 15000 });
  const progress = useQuery({ queryKey: progressKey, queryFn: ({ signal }) => plateRequest<{ run: PlateRun | null; history: PlateRun[] }>("/progress", undefined, signal), refetchInterval: 3000 });
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState<number | "all">("all");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [preview, setPreview] = useState<PlatePreview | null>(null);
  const [busy, setBusy] = useState(false);
  const actionLock = useRef(false);
  const [error, setError] = useState("");
  const [uncertain, setUncertain] = useState(false);
  const run = progress.data?.run;
  const running = run?.status === "running";
  const disabled = busy || running || uncertain || progress.isError || !progress.data || list.isError;
  const filtered = useMemo(() => filterPlateRows(list.data?.rows ?? [], site, search), [list.data, site, search]);
  const eligible = filtered.filter(row => row.eligible);
  const pagination = paginatePlateRows(filtered, page, pageSize);
  const { pageCount, currentPage } = pagination;
  const selectedRows = (list.data?.rows ?? []).filter(row => selected.has(row.rowKey));

  useEffect(() => { document.title = "Plate Push | Resident Access Portal"; }, []);
  useEffect(() => { setSelected(new Set()); setPreview(null); setError(""); }, [user?.userId]);
  useEffect(() => {
    if (run && run.status !== "running") void queryClient.invalidateQueries({ queryKey: ["plate-push", user?.userId, "list"] });
  }, [run?.id, run?.status, queryClient, user?.userId]);
  function changeFilter(action: () => void) {
    action(); setSelected(new Set()); setPage(0); setPreview(null);
  }
  function toggle(key: string) {
    setPreview(null);
    setSelected(previous => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  }
  async function makePreview(keys: string[]) {
    if (!keys.length || disabled || actionLock.current) return;
    actionLock.current = true;
    setError(""); setBusy(true); setPreview(null);
    try {
      const result = await plateRequest<PlatePreview>("/preview", { rowKeys: keys });
      setPreview(result);
    } catch (e) { setError(e instanceof Error ? e.message : "Preview failed."); }
    finally { actionLock.current = false; setBusy(false); }
  }
  async function start() {
    if (!preview || !preview.eligibleCount || disabled || actionLock.current) return;
    if (!isFutureExpiry(preview.expiresAt)) {
      setPreview(null); setError("Preview expired. Review the selection again before starting."); return;
    }
    actionLock.current = true;
    setBusy(true); setError("");
    try {
      const response = await plateRequest<{ run: PlateRun }>("/start", { rowKeys: preview.executableKeys, previewToken: preview.previewToken });
      queryClient.setQueryData(progressKey, (old: { run: PlateRun | null; history: PlateRun[] } | undefined) => ({ run: response.run, history: old?.history ?? [] }));
      setPreview(null); setSelected(new Set());
      void queryClient.invalidateQueries({ queryKey: ["plate-push", user?.userId] });
    } catch (e) {
      setError(`${e instanceof Error ? e.message : "Start failed."} Refresh progress before preparing another run.`);
      setPreview(null); setUncertain(true);
      void progress.refetch();
    } finally { actionLock.current = false; setBusy(false); }
  }
  async function cancel() {
    if (actionLock.current) return;
    actionLock.current = true;
    setBusy(true); setError("");
    try { await plateRequest("/cancel", {}); await progress.refetch(); }
    catch (e) { setError(e instanceof Error ? e.message : "Cancellation failed. Check progress before retrying."); }
    finally { actionLock.current = false; setBusy(false); }
  }
  async function refresh() {
    const result = await progress.refetch();
    await list.refetch();
    if (!result.isError) setUncertain(false);
  }
  function retry(keys: string[]) {
    // Fresh preview takes exactly failed keys, not every row for the same resident.
    setSelected(new Set()); setPreview(null);
    void makePreview(keys);
  }
  const cohort = list.data?.cohort;
  return <Layout><div className="p-4 md:p-8 space-y-6 max-w-[1600px] mx-auto w-full">
    <header className="flex flex-wrap justify-between items-start gap-4">
      <div><h1 className="text-2xl font-bold tracking-tight flex items-center gap-2"><Car className="h-6 w-6" />Plate Push</h1>
        <p className="text-muted-foreground mt-1">Choose a gate, select residents, and push their current plates.</p></div>
      <Button data-testid="refresh-plate-push" variant="outline" disabled={busy || list.isFetching || progress.isFetching} onClick={() => void refresh()}><RefreshCw className="h-4 w-4 mr-2" />Refresh data & progress</Button>
    </header>
    <Alert><ShieldCheck className="h-4 w-4" /><AlertTitle>Current plates only</AlertTitle><AlertDescription>The supplied list identifies this resident group only. Plates and gate readiness come from the current database. Adds plates to existing accounts only — no account, PIN, NFC, permission or name changes, and no deletions.</AlertDescription></Alert>
    {error && <Alert variant="destructive" data-testid="plate-action-error"><AlertTitle>Action needs attention</AlertTitle><AlertDescription>{error}</AlertDescription></Alert>}
    {progress.isError && <Alert variant="destructive" data-testid="plate-progress-error"><AlertTitle>Progress unavailable — starting is disabled</AlertTitle><AlertDescription>{progress.error.message} Use Refresh data & progress to retry.</AlertDescription></Alert>}
    {progress.isLoading && <p role="status">Loading saved run progress…</p>}
    {run && <PlatePushRun key={run.id} run={run} busy={busy || uncertain || progress.isError} onCancel={() => void cancel()} onRetry={retry} />}
    {progress.data && !run && <p className="text-sm text-muted-foreground" data-testid="plate-no-run">No plate-only run has been recorded.</p>}
    {list.isLoading && <p role="status" data-testid="plate-list-loading">Loading current residents and gate readiness…</p>}
    {list.isError && <Alert variant="destructive" data-testid="plate-list-error"><AlertTitle>Resident site records could not be loaded</AlertTitle><AlertDescription>{list.error.message} Refresh to retry; any previously displayed data may be stale.</AlertDescription></Alert>}
    {cohort && <div data-testid="plate-cohort-counts" className="space-y-2">
      <p><strong>{cohort.matched.toLocaleString()}</strong> current database residents matched of <strong>{cohort.requested.toLocaleString()}</strong> requested residents.</p>
      {cohort.referenceRows && <p className="text-sm text-muted-foreground">{cohort.referenceRows.toLocaleString()} reference rows across East and West represent {cohort.requested.toLocaleString()} distinct residents, not separate people at each gate.</p>}
      {(cohort.missing + cohort.mismatched + cohort.unresolved) > 0 && <p className="text-sm text-muted-foreground">{cohort.missing} missing from this database · {cohort.mismatched} IDs belong to different database identities · {cohort.unresolved} unresolved. Only verified current records appear below; production records are not imported into this environment.</p>}
    </div>}
    {list.data && <section className="rounded-lg border bg-card overflow-hidden">
      <div className="p-5 space-y-4">
        <div className="flex flex-wrap gap-3 items-end">
          <label className="text-sm space-y-1">Gate<select data-testid="filter-plate-site" aria-label="Gate" className="block h-10 border rounded-md bg-background px-3" value={site} disabled={busy} onChange={e => changeFilter(() => setSite(e.target.value))}><option value="East">East gate</option><option value="West">West gate</option></select></label>
          <div className="flex-1 min-w-52"><label htmlFor="plate-search" className="text-sm">Search ID, name or plate</label><Input id="plate-search" data-testid="search-plate-rows" value={search} disabled={busy} onChange={e => changeFilter(() => setSearch(e.target.value))} placeholder="Search current residents and plates" /></div>
          <Button data-testid="export-plate-list" variant="outline" disabled={!filtered.length} onClick={() => exportPlateRows(filtered)}><Download className="h-4 w-4 mr-2" />Export filtered ({filtered.length})</Button>
        </div>
        <p className="text-xs text-muted-foreground">One row per resident at {site} gate. Readiness checked {new Date(list.data.checkedAt).toLocaleString()}. Changing filters clears selection.</p>
        <div className="flex flex-wrap gap-3 items-center">
          <Button data-testid="select-filtered-plates" variant="outline" disabled={disabled || !filtered.length} onClick={() => { setSelected(allFilteredPlateKeys(filtered)); setPreview(null); }}>Select all matching residents ({filtered.length})</Button>
          <Button data-testid="clear-plate-selection" variant="ghost" disabled={busy || !selected.size} onClick={() => { setSelected(new Set()); setPreview(null); }}>Clear selection</Button>
          <Button data-testid="preview-plates" disabled={disabled || !selected.size} onClick={() => void makePreview([...selected])}>{busy ? "Checking…" : `Review selected (${selected.size})`}</Button>
        </div>
        <p className="text-sm" data-testid="plate-filter-counts">{filtered.length} residents · {eligible.length} ready · {filtered.length - eligible.length} need attention · {selectedRows.length} selected for {site} gate.</p>
        <p className="text-xs text-muted-foreground">Select all includes every matching resident across pages, including blocked residents for review. Review does not sync anything; only the explicitly confirmed ready subset can be pushed.</p>
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <span data-testid="plate-visible-range">Showing {pagination.first}–{pagination.last} of {filtered.length} residents</span>
          <label>Residents per page <select aria-label="Residents per page" data-testid="plate-page-size" className="border rounded-md bg-background p-2" value={pageSize} onChange={e => { setPageSize(e.target.value === "all" ? "all" : Number(e.target.value)); setPage(0); }}>
            <option value="50">50</option><option value="100">100</option><option value="250">250</option><option value="all">All</option>
          </select></label>
        </div>
      </div>
      {!filtered.length ? <p className="p-6 text-muted-foreground" data-testid="plate-list-empty">No current cohort residents match. Clear search or check the environment membership counts above.</p>
        : <PlatePushTable rows={pagination.rows} selected={selected} onToggle={toggle} disabled={!!disabled} />}
      <div className="p-4 border-t flex gap-3 items-center text-sm"><Button data-testid="plate-previous" variant="outline" size="sm" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>Previous</Button><span>Page {currentPage + 1} of {pageCount}</span><Button data-testid="plate-next" variant="outline" size="sm" disabled={currentPage + 1 >= pageCount} onClick={() => setPage(currentPage + 1)}>Next</Button></div>
    </section>}
    <Dialog open={!!preview} onOpenChange={open => { if (!open && !busy) setPreview(null); }}>
      <DialogContent><DialogHeader><DialogTitle>Confirm plate-only additions</DialogTitle><DialogDescription>Current database checks are complete. Confirm to add these residents' current plates to their existing gate accounts.</DialogDescription></DialogHeader>
        {preview && <div className="space-y-3 text-sm" data-testid="plate-preview-summary">
          <p className="font-semibold">{new Set(preview.rows.map(row => row.residentId)).size} selected residents · {preview.rows.reduce((total, row) => total + row.currentPlates.length, 0)} current plates</p>
          <div className="rounded-md border p-3">{Object.entries(preview.gateCounts).map(([gate, count]) => <div key={gate}>{gate} gate: {count} residents</div>)}</div>
          <p>{preview.eligibleCount} ready · {preview.blockedCount} need attention</p>
          {preview.blockedCount > 0 && <div className="space-y-2">
            <p className="text-destructive">{preview.blockedCount} blocked residents will NOT be pushed.{!preview.eligibleCount && " No residents are ready. Resolve the reasons below, then refresh and review again; no sync can start."}</p>
            <ul className="max-h-60 overflow-y-auto rounded-md border p-3 space-y-3" data-testid="plate-preview-blocked">
              {preview.rows.filter(row => !row.eligible).map(row => <li key={row.rowKey}><strong>{row.currentName} (ID {row.residentId}, {row.siteLabel})</strong><ul>{row.blockedReasons.map((reason, index) => <li key={index}>{reason}</li>)}</ul></li>)}
            </ul>
          </div>}
          <p>No users created. No PIN, NFC, names, policies or existing plates changed or removed. Any controller or account that cannot be verified fails closed.</p>
          <p className="text-xs text-muted-foreground">Preview expires {new Date(preview.expiresAt).toLocaleString()}. Changed data requires a new preview.</p>
        </div>}
        <DialogFooter><Button data-testid="close-plate-preview" variant="outline" disabled={busy} onClick={() => setPreview(null)}>Back</Button><Button data-testid="confirm-plate-start" disabled={!!disabled || !preview || !preview.eligibleCount || Date.parse(preview.expiresAt) <= Date.now()} onClick={() => void start()}>{busy ? "Starting…" : `Confirm push for ${preview?.eligibleCount ?? 0} ready residents`}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  </div></Layout>;
}