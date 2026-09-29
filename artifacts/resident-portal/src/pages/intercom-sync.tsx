import { useState, useEffect } from "react";
import { useGetIntercomReadOnlyReport, useListSites } from "@workspace/api-client-react";
import { Layout } from "@/components/layout";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import {
  PhoneCall,
  Eye,
  Play,
  Square,
  CheckCircle2,
  AlertCircle,
  Loader2,
  ChevronDown,
  ChevronUp,
  Users,
  Home,
  WifiOff,
  Download,
} from "lucide-react";

const LS_SITE_KEY   = "intercom-sync-site-slug";
const LS_PREFIX_KEY = "intercom-sync-unit-prefix";

interface PreviewUnit {
  displayName: string;
  employeeNumber: string;
  residentCount: number;
  primaryEmail: string | null;
}

interface PreviewResult {
  totalUnits: number;
  totalResidents: number;
  skipped: number;
  units: PreviewUnit[];
}

interface SyncProgress {
  running: boolean;
  created: number;
  updated: number;
  failed: number;
  total: number;
  errors: string[];
  finishedAt: string | null;
}

const POLL_INTERVAL = 2500;

export default function IntercomSync() {
  const { toast } = useToast();
  const { data: readOnlyReport, isLoading: reportLoading, error: reportError, refetch: refreshReport } = useGetIntercomReadOnlyReport();
  const [exporting, setExporting] = useState(false);

  async function downloadReport(format: "csv" | "xlsx", siteSlug?: string) {
    setExporting(true);
    try {
      const params = new URLSearchParams({ format });
      if (siteSlug) params.set("site", siteSlug);
      const response = await fetch(`/api/sync/intercom/report/export?${params}`, { credentials: "same-origin", cache: "no-store" });
      if (!response.ok) {
        const body = await response.json() as { error?: string };
        throw new Error(body.error ?? "Export failed");
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = format === "xlsx" ? "intercom-east-west-report.xlsx" : `intercom-${siteSlug}.csv`;
      anchor.click();
      URL.revokeObjectURL(url);
    } catch (error) {
      toast({ title: "Export failed", description: error instanceof Error ? error.message : "Could not download report", variant: "destructive" });
    } finally {
      setExporting(false);
    }
  }

  const { data: sites, isLoading: isSitesLoading } = useListSites();

  const [selectedSiteSlug, setSelectedSiteSlug] = useState(
    () => localStorage.getItem(LS_SITE_KEY) ?? "",
  );
  const [unitPrefix, setUnitPrefix] = useState(
    () => localStorage.getItem(LS_PREFIX_KEY) ?? "Unit",
  );

  const [isPreviewing, setIsPreviewing] = useState(false);
  const [preview, setPreview]           = useState<PreviewResult | null>(null);
  const [showAllUnits, setShowAllUnits] = useState(false);

  const [isSyncing, setIsSyncing] = useState(false);
  const [progress, setProgress]   = useState<SyncProgress | null>(null);
  const [pollTimer, setPollTimer] = useState<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    localStorage.setItem(LS_SITE_KEY, selectedSiteSlug);
  }, [selectedSiteSlug]);
  useEffect(() => {
    localStorage.setItem(LS_PREFIX_KEY, unitPrefix);
  }, [unitPrefix]);

  // Default to first site once loaded
  useEffect(() => {
    if (sites && sites.length > 0 && !selectedSiteSlug) {
      setSelectedSiteSlug(sites[0]!.slug);
    }
  }, [sites, selectedSiteSlug]);

  // On mount: resume a job that was already running
  useEffect(() => {
    void fetch("/api/sync/intercom/progress")
      .then((r) => r.json() as Promise<SyncProgress>)
      .then((data) => {
        if (data.running) {
          setIsSyncing(true);
          setProgress(data);
          startPolling();
        } else if (data.finishedAt) {
          setProgress(data);
        }
      })
      .catch(() => {});
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    return () => { if (pollTimer) clearInterval(pollTimer); };
  }, [pollTimer]);

  function startPolling() {
    const id = setInterval(async () => {
      try {
        const r    = await fetch("/api/sync/intercom/progress");
        const data = await r.json() as SyncProgress;
        setProgress(data);
        if (!data.running) {
          clearInterval(id);
          setPollTimer(null);
          setIsSyncing(false);
          if (data.finishedAt) {
            const done = data.created + data.updated + data.failed;
            toast({
              title: data.failed === 0
                ? `Intercom sync complete — ${done} units processed`
                : `Intercom sync finished with ${data.failed} error${data.failed !== 1 ? "s" : ""}`,
              description: `${data.created} created · ${data.updated} updated · ${data.failed} failed`,
              variant: data.failed > 0 ? "destructive" : "default",
            });
          }
        }
      } catch { /* ignore transient errors during poll */ }
    }, POLL_INTERVAL);
    setPollTimer(id);
  }

  const activeSite = sites?.find((s) => s.slug === selectedSiteSlug);
  const siteReady  = !!activeSite && !!activeSite.bridgeHost;

  async function handlePreview() {
    setIsPreviewing(true);
    setPreview(null);
    try {
      const res  = await fetch("/api/sync/intercom", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ siteSlug: selectedSiteSlug || undefined, unitPrefix, dryRun: true }),
      });
      const data = await res.json() as { error?: string } & Partial<PreviewResult>;
      if (!res.ok) {
        toast({ title: data.error ?? "Preview failed", variant: "destructive" });
        return;
      }
      setPreview({
        totalUnits:     data.totalUnits     ?? 0,
        totalResidents: data.totalResidents ?? 0,
        skipped:        data.skipped        ?? 0,
        units:          data.units          ?? [],
      });
      setShowAllUnits(false);
    } catch {
      toast({ title: "Could not reach server", variant: "destructive" });
    } finally {
      setIsPreviewing(false);
    }
  }

  async function handleStopSync() {
    try {
      await fetch("/api/sync/intercom", { method: "DELETE" });
      toast({ title: "Stop requested — finishing the current unit then halting" });
    } catch {
      toast({ title: "Could not reach server", variant: "destructive" });
    }
  }

  async function handleRunSync() {
    setIsSyncing(true);
    setProgress(null);
    try {
      const res  = await fetch("/api/sync/intercom", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ siteSlug: selectedSiteSlug || undefined, unitPrefix, dryRun: false }),
      });
      const data = await res.json() as { error?: string; totalUnits?: number };
      if (!res.ok) {
        toast({ title: data.error ?? "Failed to start sync", variant: "destructive" });
        setIsSyncing(false);
        return;
      }
      setProgress({
        running: true, created: 0, updated: 0, failed: 0,
        total: data.totalUnits ?? 0, errors: [], finishedAt: null,
      });
      toast({ title: `Sync started — ${data.totalUnits ?? "?"} units to process` });
      startPolling();
    } catch {
      toast({ title: "Could not start sync", variant: "destructive" });
      setIsSyncing(false);
    }
  }

  const completed     = progress ? progress.created + progress.updated + progress.failed : 0;
  const pct           = progress && progress.total > 0 ? Math.round((completed / progress.total) * 100) : 0;
  const visibleUnits  = preview
    ? showAllUnits ? preview.units : preview.units.slice(0, 20)
    : [];

  return (
    <Layout>
      <div className="max-w-3xl space-y-6">

        {/* Header */}
        <div>
          <div className="flex items-start sm:items-center gap-2 mb-1">
            <PhoneCall className="h-5 w-5 text-primary" />
            <h1 className="text-xl sm:text-2xl font-bold">Intercom Directory Sync</h1>
          </div>
          <p className="text-muted-foreground text-sm">
            Phase 1 is read-only. It shows local Resident ID links; the UniFi API does not currently expose verifiable directory membership or invitation status.
          </p>
        </div>

        <Card data-testid="card-intercom-read-only-report">
          <CardHeader>
            <CardTitle>East &amp; West Gate · Linked resident report</CardTitle>
            <CardDescription>
              Local database snapshot only. No UniFi scan or write is performed. Directory membership, call receivers and invitation status are unavailable—not “none” or “missing.”
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex flex-wrap gap-2 items-center">
              <Button data-testid="button-refresh-intercom-report" variant="outline" onClick={() => void refreshReport()} disabled={reportLoading}>Refresh local report</Button>
              <Button data-testid="button-export-intercom-workbook" variant="outline" disabled={exporting || !readOnlyReport} onClick={() => void downloadReport("xlsx")}>
                <Download className="h-4 w-4 mr-2" />Excel · two site tabs
              </Button>
              {readOnlyReport && <span data-testid="text-intercom-report-freshness" className="text-xs text-muted-foreground">Local snapshot: {new Date(readOnlyReport.generatedAt).toLocaleString()}</span>}
            </div>
            {reportLoading && <p role="status">Loading local links…</p>}
            {reportError && <p role="alert" className="text-sm text-destructive">Could not load intercom report. Check admin access and try again.</p>}
            {readOnlyReport?.sites.map(site => (
              <section key={site.siteSlug} className="rounded-lg border p-4 space-y-3" data-testid={`section-intercom-report-${site.siteSlug}`}>
                <div className="flex flex-wrap gap-2 items-center justify-between">
                  <h2 className="font-semibold">{site.siteName} · {site.rows.length} local links</h2>
                  <Button data-testid={`button-export-intercom-${site.siteSlug}`} size="sm" variant="outline" disabled={exporting} onClick={() => void downloadReport("csv", site.siteSlug)}>
                    <Download className="h-4 w-4 mr-1" />CSV · all {site.rows.length}
                  </Button>
                </div>
                {site.rows.length === 0 ? <p className="text-sm text-muted-foreground">No locally linked residents for this site.</p> : (
                  <div className="max-h-80 overflow-auto">
                    <table className="w-full min-w-[950px] text-xs text-left">
                      <thead><tr className="border-b"><th className="p-2">Resident ID</th><th className="p-2">Intended label</th><th className="p-2">UniFi user ID</th><th className="p-2">Local link / flags</th><th className="p-2">Directory</th><th className="p-2">Invitation</th></tr></thead>
                      <tbody>{site.rows.map(row => (
                        <tr key={row.residentId} className="border-b" data-testid={`row-intercom-${site.siteSlug}-${row.residentId}`}>
                          <td className="p-2 font-mono">{row.residentId}</td>
                          <td className="p-2">{row.intendedLabel || "Address or surname missing"}</td>
                          <td className="p-2 font-mono break-all">{row.unifiUserId || "No local ID"}</td>
                          <td className="p-2">{row.linkStatus}{row.flags.length > 0 ? ` · ${row.flags.join("; ")}` : ""}</td>
                          <td className="p-2">{row.directoryStatus}</td>
                          <td className="p-2">{row.invitationStatus}</td>
                        </tr>
                      ))}</tbody>
                    </table>
                  </div>
                )}
              </section>
            ))}
          </CardContent>
        </Card>

        {/* Settings */}
        <Card>
          <CardHeader className="pb-4">
            <CardTitle className="text-base">Settings</CardTitle>
            <CardDescription>
              Choose which UniFi site has your intercom hardware, then adjust the unit label prefix if needed.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">

            {/* Site picker */}
            <div className="space-y-1.5">
              <Label>UniFi site</Label>
              {isSitesLoading ? (
                <div className="h-9 rounded-md border bg-muted animate-pulse" />
              ) : !sites || sites.length === 0 ? (
                <p className="text-sm text-destructive">
                  No sites configured — add a site in Settings → Sites first.
                </p>
              ) : (
                <>
                  <Select
                    value={selectedSiteSlug}
                    onValueChange={setSelectedSiteSlug}
                    disabled={isSyncing}
                  >
                    <SelectTrigger>
                      <SelectValue placeholder="Select a site…" />
                    </SelectTrigger>
                    <SelectContent>
                      {sites.map((s) => (
                        <SelectItem key={s.slug} value={s.slug}>
                          {s.name}
                          {!s.bridgeHost && (
                            <span className="ml-2 text-xs text-amber-600">(no bridge)</span>
                          )}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>

                  {activeSite && !activeSite.bridgeHost && (
                    <div className="flex items-start gap-2 text-xs p-2 rounded-md bg-amber-50 text-amber-800 dark:bg-amber-950/20 dark:text-amber-400 border border-amber-200 dark:border-amber-800/50">
                      <WifiOff className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                      <span>
                        This site has no bridge URL configured. Go to{" "}
                        <strong>Sync Center → Site card → Settings</strong> to add one, or use{" "}
                        <strong>Bridge Setup</strong> from the sidebar.
                      </span>
                    </div>
                  )}
                </>
              )}
            </div>

            {/* Unit prefix */}
            <div className="space-y-1.5">
              <Label htmlFor="unit-prefix">Unit prefix</Label>
              <Input
                id="unit-prefix"
                placeholder="Unit"
                value={unitPrefix}
                onChange={(e) => setUnitPrefix(e.target.value)}
                disabled={isSyncing}
                className="max-w-xs"
              />
              <p className="text-xs text-muted-foreground">
                Prepended to bare numbers — e.g. "101" becomes "Unit 101". Leave blank to use the raw value.
              </p>
            </div>
          </CardContent>
        </Card>

        {/* Actions */}
        <div className="flex flex-wrap gap-3 items-center">
          <Button
            variant="outline"
            onClick={() => void handlePreview()}
            disabled={isPreviewing || isSyncing || isSitesLoading}
            className="gap-2"
          >
            {isPreviewing
              ? <Loader2 className="h-4 w-4 animate-spin" />
              : <Eye className="h-4 w-4" />}
            {isPreviewing ? "Loading preview…" : "Preview units"}
          </Button>

          <Button
            onClick={() => void handleRunSync()}
            disabled
            className="gap-2"
            title="Phase 2 writes are blocked until duplicate cleanup and Resident ID linking are verified on both sites."
          >
            {isSyncing
              ? <Loader2 className="h-4 w-4 animate-spin" />
              : <Play className="h-4 w-4" />}
            {isSyncing ? "Syncing…" : "Run sync"}
          </Button>
          <p className="text-xs text-amber-700">Legacy unit sync is disabled during the read-only Phase 1 review. No directory or invitation writes are authorized.</p>

          {isSyncing && (
            <Button
              variant="destructive"
              onClick={() => void handleStopSync()}
              className="gap-2"
            >
              <Square className="h-4 w-4" />
              Stop sync
            </Button>
          )}

          {activeSite && !siteReady && !isSyncing && (
            <p className="text-xs text-amber-700 dark:text-amber-400 self-center">
              Configure a bridge URL for this site to enable live sync
            </p>
          )}
        </div>

        {/* Progress / Result */}
        {progress && (
          <Card className={progress.failed > 0 && !progress.running ? "border-destructive/40" : ""}>
            <CardHeader className="pb-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <CardTitle className="text-base flex items-center gap-2">
                  {progress.running ? (
                    <><Loader2 className="h-4 w-4 animate-spin text-blue-500" />Sync in progress…</>
                  ) : progress.failed === 0 ? (
                    <><CheckCircle2 className="h-4 w-4 text-green-500" />Sync complete</>
                  ) : (
                    <><AlertCircle className="h-4 w-4 text-destructive" />Sync finished with errors</>
                  )}
                </CardTitle>
                {progress.finishedAt && (
                  <span className="text-xs text-muted-foreground">
                    {new Date(progress.finishedAt).toLocaleString()}
                  </span>
                )}
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              {progress.running && progress.total > 0 && (
                <div className="space-y-1.5">
                  <div className="flex justify-between text-xs text-muted-foreground">
                    <span>{completed} of {progress.total} units processed</span>
                    <span>{pct}%</span>
                  </div>
                  <Progress value={pct} className="h-2" />
                </div>
              )}

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-center">
                <div>
                  <div className="text-xl font-bold text-green-600 dark:text-green-400">{progress.created}</div>
                  <div className="text-xs text-muted-foreground mt-0.5">Created</div>
                </div>
                <div>
                  <div className="text-xl font-bold text-blue-600 dark:text-blue-400">{progress.updated}</div>
                  <div className="text-xs text-muted-foreground mt-0.5">Updated</div>
                </div>
                <div>
                  <div className={`text-xl font-bold ${progress.failed > 0 ? "text-destructive" : "text-muted-foreground"}`}>
                    {progress.failed}
                  </div>
                  <div className="text-xs text-muted-foreground mt-0.5">Failed</div>
                </div>
                <div>
                  <div className="text-xl font-bold text-muted-foreground">{progress.total}</div>
                  <div className="text-xs text-muted-foreground mt-0.5">Total</div>
                </div>
              </div>

              {progress.errors.length > 0 && (
                <div className="space-y-1">
                  <p className="text-xs font-medium text-destructive">Errors:</p>
                  <div className="max-h-40 overflow-y-auto space-y-1">
                    {progress.errors.map((e, i) => (
                      <div key={i} className="text-xs bg-destructive/10 text-destructive rounded p-2 break-words">
                        {e}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
        )}

        {/* Preview table */}
        {preview && (
          <Card>
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <CardTitle className="text-base">Unit preview</CardTitle>
                <div className="flex items-center gap-2 flex-wrap">
                  <Badge variant="outline" className="gap-1 text-xs">
                    <Home className="h-3 w-3" />{preview.totalUnits} units
                  </Badge>
                  <Badge variant="outline" className="gap-1 text-xs">
                    <Users className="h-3 w-3" />{preview.totalResidents} residents
                  </Badge>
                  {preview.skipped > 0 && (
                    <Badge variant="outline" className="text-xs text-amber-700 border-amber-300">
                      {preview.skipped} skipped (no unit set)
                    </Badge>
                  )}
                </div>
              </div>
              <CardDescription>
                These entries will be created or updated in the UniFi intercom directory.
              </CardDescription>
            </CardHeader>
            <CardContent className="p-0">
              <div className="overflow-x-auto">
                <table className="w-full min-w-[640px] text-sm">
                  <thead>
                    <tr className="border-b bg-muted/40">
                      <th className="text-left px-4 py-2 text-xs font-medium text-muted-foreground">Unit name</th>
                      <th className="text-left px-4 py-2 text-xs font-medium text-muted-foreground">Stable key</th>
                      <th className="text-center px-4 py-2 text-xs font-medium text-muted-foreground">Residents</th>
                      <th className="text-left px-4 py-2 text-xs font-medium text-muted-foreground">Primary email</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleUnits.map((u) => (
                      <tr key={u.employeeNumber} className="border-b last:border-0 hover:bg-muted/30">
                        <td className="px-4 py-2 font-medium">{u.displayName}</td>
                        <td className="px-4 py-2 text-xs text-muted-foreground font-mono">{u.employeeNumber}</td>
                        <td className="px-4 py-2 text-center">
                          <Badge variant="secondary" className="text-xs tabular-nums">{u.residentCount}</Badge>
                        </td>
                        <td className="px-4 py-2 text-xs text-muted-foreground truncate max-w-[200px]">
                          {u.primaryEmail ?? <span className="italic">no email</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {preview.units.length > 20 && (
                <div className="px-4 py-3 border-t">
                  <Button
                    variant="ghost" size="sm"
                    className="gap-1.5 text-xs w-full"
                    onClick={() => setShowAllUnits((v) => !v)}
                  >
                    {showAllUnits ? (
                      <><ChevronUp className="h-3.5 w-3.5" />Show fewer</>
                    ) : (
                      <><ChevronDown className="h-3.5 w-3.5" />Show all {preview.units.length} units</>
                    )}
                  </Button>
                </div>
              )}
            </CardContent>
          </Card>
        )}
      </div>
    </Layout>
  );
}
