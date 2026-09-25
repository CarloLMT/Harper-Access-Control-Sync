import { useEffect, useMemo, useState } from "react";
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
import { exportPlateRows, filterPlateRows, plateRequest, type PlateList, type PlatePreview, type PlateRun } from "@/lib/plate-push";

export default function PlatePush() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const listKey = ["plate-push", user?.userId, "list"];
  const progressKey = ["plate-push", user?.userId, "progress"];
  const list = useQuery({ queryKey: listKey, queryFn: ({ signal }) => plateRequest<PlateList>("", undefined, signal), refetchInterval: 15000 });
  const progress = useQuery({ queryKey: progressKey, queryFn: ({ signal }) => plateRequest<{ run: PlateRun | null; history: PlateRun[] }>("/progress", undefined, signal), refetchInterval: 3000 });
  const [site, setSite] = useState("East");
  const [batch, setBatch] = useState("NOW");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [preview, setPreview] = useState<PlatePreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [uncertain, setUncertain] = useState(false);
  const run = progress.data?.run;
  const running = run?.status === "running";
  const disabled = busy || running || uncertain || progress.isError || !progress.data || list.isError;
  const filtered = useMemo(() => filterPlateRows(list.data?.rows ?? [], site, batch, search), [list.data, site, batch, search]);
  const eligible = filtered.filter(row => row.eligible);
  const pageCount = Math.max(1, Math.ceil(filtered.length / 50));
  const currentPage = Math.min(page, pageCount - 1);
  const selectedRows = (list.data?.rows ?? []).filter(row => selected.has(row.rowKey));
  const scope = ["East", "West"].map(gate => `${gate}: ${selectedRows.filter(row => row.siteLabel === gate).length}`).join(" · ");

  useEffect(() => { document.title = "Plate Push | Resident Access Portal"; }, []);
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
    if (!keys.length || disabled) return;
    setError(""); setBusy(true); setPreview(null);
    try {
      const result = await plateRequest<PlatePreview>("/preview", { rowKeys: keys });
      setPreview(result);
    } catch (e) { setError(e instanceof Error ? e.message : "Preview failed."); }
    finally { setBusy(false); }
  }
  async function start() {
    if (!preview || disabled) return;
    setBusy(true); setError("");
    try {
      const response = await plateRequest<{ run: PlateRun }>("/start", { rowKeys: preview.rows.map(row => row.rowKey), previewToken: preview.previewToken });
      queryClient.setQueryData(progressKey, (old: { run: PlateRun | null; history: PlateRun[] } | undefined) => ({ run: response.run, history: old?.history ?? [] }));
      setPreview(null); setSelected(new Set());
      void queryClient.invalidateQueries({ queryKey: ["plate-push", user?.userId] });
    } catch (e) {
      setError(`${e instanceof Error ? e.message : "Start failed."} Refresh progress before preparing another run.`);
      setPreview(null); setUncertain(true);
      void progress.refetch();
    } finally { setBusy(false); }
  }
  async function cancel() {
    setBusy(true); setError("");
    try { await plateRequest("/cancel", {}); await progress.refetch(); }
    catch (e) { setError(e instanceof Error ? e.message : "Cancellation failed. Check progress before retrying."); }
    finally { setBusy(false); }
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
  const manifest = list.data?.manifest;
  return <Layout><div className="p-4 md:p-8 space-y-6 max-w-[1600px] mx-auto w-full">
    <header className="flex flex-wrap justify-between items-start gap-4">
      <div><h1 className="text-2xl font-bold tracking-tight flex items-center gap-2"><Car className="h-6 w-6" />Plate Push</h1>
        <p className="text-muted-foreground mt-1">Priority plate-only additions to existing gate accounts.</p></div>
      <Button data-testid="refresh-plate-push" variant="outline" disabled={busy || list.isFetching || progress.isFetching} onClick={() => void refresh()}><RefreshCw className="h-4 w-4 mr-2" />Refresh data & progress</Button>
    </header>
    <Alert><ShieldCheck className="h-4 w-4" /><AlertTitle>Plate-only, explicitly approved</AlertTitle><AlertDescription>Only valid current database plates are write sources. CSV plates are reference only. No account creation, PIN, NFC, policy, name changes or deletions. Loading this page never pushes plates. Preview and confirmation are required; controller safety is rechecked before writing.</AlertDescription></Alert>
    {error && <Alert variant="destructive" data-testid="plate-action-error"><AlertTitle>Action needs attention</AlertTitle><AlertDescription>{error}</AlertDescription></Alert>}
    {progress.isError && <Alert variant="destructive" data-testid="plate-progress-error"><AlertTitle>Progress unavailable — starting is disabled</AlertTitle><AlertDescription>{progress.error.message} Use Refresh data & progress to retry.</AlertDescription></Alert>}
    {progress.isLoading && <p role="status">Loading saved run progress…</p>}
    {run && <PlatePushRun key={run.id} run={run} busy={busy || uncertain || progress.isError} onCancel={() => void cancel()} onRetry={retry} />}
    {progress.data && !run && <p className="text-sm text-muted-foreground" data-testid="plate-no-run">No plate-only run has been recorded.</p>}
    {list.isLoading && <p role="status" data-testid="plate-list-loading">Loading CSV site records and current database safety checks…</p>}
    {list.isError && <Alert variant="destructive" data-testid="plate-list-error"><AlertTitle>Resident site records could not be loaded</AlertTitle><AlertDescription>{list.error.message} Refresh to retry; any previously displayed data may be stale.</AlertDescription></Alert>}
    {manifest && <div className="grid grid-cols-2 lg:grid-cols-4 gap-4" data-testid="plate-manifest-counts">
      {[["All CSV site records", manifest.totalRows], ["Distinct resident profiles in CSV", manifest.distinctResidents], ["NOW site records", manifest.nowRows], ["LATER site records", manifest.laterRows]].map(([label, value]) => <div key={label} className="rounded-lg border bg-card p-4"><div className="text-2xl font-semibold">{Number(value).toLocaleString()}</div><div className="text-xs text-muted-foreground mt-1">{label}</div></div>)}
    </div>}
    {list.data && <section className="rounded-lg border bg-card overflow-hidden">
      <div className="p-5 space-y-4">
        <div className="flex flex-wrap gap-3 items-end">
          <label className="text-sm space-y-1">Gate scope<select data-testid="filter-plate-site" aria-label="Gate scope" className="block h-10 border rounded-md bg-background px-3" value={site} disabled={busy} onChange={e => changeFilter(() => setSite(e.target.value))}><option value="East">East only</option><option value="West">West only</option><option value="all">Both East & West</option></select></label>
          <label className="text-sm space-y-1">CSV batch<select data-testid="filter-plate-batch" aria-label="CSV batch" className="block h-10 border rounded-md bg-background px-3" value={batch} disabled={busy} onChange={e => changeFilter(() => setBatch(e.target.value))}><option value="NOW">NOW — priority</option><option value="LATER">LATER — review</option><option value="all">All batches</option></select></label>
          <div className="flex-1 min-w-52"><label htmlFor="plate-search" className="text-sm">Search ID, name or plate</label><Input id="plate-search" data-testid="search-plate-rows" value={search} disabled={busy} onChange={e => changeFilter(() => setSearch(e.target.value))} placeholder="Search current DB and CSV references" /></div>
          <Button data-testid="export-plate-list" variant="outline" disabled={!filtered.length} onClick={() => exportPlateRows(filtered)}><Download className="h-4 w-4 mr-2" />Export filtered ({filtered.length})</Button>
        </div>
        <p className="text-xs text-muted-foreground">NOW is prioritized by default. Choose All batches and Both gates to see every CSV row. Changing any filter clears selection. Blocked rows remain visible and cannot be selected. Checked {new Date(list.data.checkedAt).toLocaleString()}.</p>
        <div className="flex flex-wrap gap-3 items-center">
          <Button data-testid="select-filtered-plates" variant="outline" disabled={disabled || !eligible.length} onClick={() => { setSelected(new Set(eligible.map(row => row.rowKey))); setPreview(null); }}>Select all filtered eligible ({eligible.length})</Button>
          <Button data-testid="clear-plate-selection" variant="ghost" disabled={busy || !selected.size} onClick={() => { setSelected(new Set()); setPreview(null); }}>Clear selection</Button>
          <Button data-testid="preview-plates" disabled={disabled || !selected.size} onClick={() => void makePreview([...selected])}>{busy ? "Working…" : `Preview ${selected.size} selected site records`}</Button>
        </div>
        <p className="text-sm" data-testid="plate-filter-counts">{filtered.length} filtered site records · {eligible.length} eligible · {filtered.length - eligible.length} blocked. Selected: {selected.size} site records / {new Set(selectedRows.map(row => row.residentId)).size} profiles ({scope}).</p>
      </div>
      {!filtered.length ? <p className="p-6 text-muted-foreground" data-testid="plate-list-empty">No site records match these filters. Try All batches, Both gates, or clear search.</p>
        : <PlatePushTable rows={filtered.slice(currentPage * 50, (currentPage + 1) * 50)} selected={selected} onToggle={toggle} disabled={!!disabled} />}
      <div className="p-4 border-t flex gap-3 items-center text-sm"><Button data-testid="plate-previous" variant="outline" size="sm" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>Previous</Button><span>Page {currentPage + 1} of {pageCount} · 50 site records per page</span><Button data-testid="plate-next" variant="outline" size="sm" disabled={currentPage + 1 >= pageCount} onClick={() => setPage(currentPage + 1)}>Next</Button></div>
    </section>}
    <Dialog open={!!preview} onOpenChange={open => { if (!open && !busy) setPreview(null); }}>
      <DialogContent><DialogHeader><DialogTitle>Confirm plate-only additions</DialogTitle><DialogDescription>Preview makes no controller writes. Confirmation adds only current DB plates to existing mapped accounts at the sites below.</DialogDescription></DialogHeader>
        {preview && <div className="space-y-3 text-sm" data-testid="plate-preview-summary">
          <p className="font-semibold">{preview.rows.length} selected site records · {new Set(preview.rows.map(row => row.residentId)).size} resident profiles</p>
          <div className="rounded-md border p-3">{Object.entries(preview.gateCounts).map(([gate, count]) => <div key={gate}>{gate}: {count} site records</div>)}</div>
          <p>{preview.eligibleCount} eligible · {preview.blockedCount} blocked</p>
          {preview.blockedCount > 0 && <p className="text-destructive">Start blocked. Close this preview and refresh the list to review safety changes.</p>}
          <p>No users created. No PIN, NFC, names, policies or existing plates changed or removed. Any controller or account that cannot be verified fails closed.</p>
          <p className="text-xs text-muted-foreground">Preview expires {new Date(preview.expiresAt).toLocaleString()}. Changed data requires a new preview.</p>
        </div>}
        <DialogFooter><Button data-testid="close-plate-preview" variant="outline" disabled={busy} onClick={() => setPreview(null)}>Back</Button><Button data-testid="confirm-plate-start" disabled={!!disabled || !preview || preview.blockedCount > 0 || !preview.eligibleCount || Date.parse(preview.expiresAt) <= Date.now()} onClick={() => void start()}>{busy ? "Starting…" : "Confirm plate-only push"}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  </div></Layout>;
}