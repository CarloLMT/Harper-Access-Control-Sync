import { useState, useEffect } from "react";
import { Layout } from "@/components/layout";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { useToast } from "@/hooks/use-toast";
import {
  PhoneCall,
  Eye,
  Play,
  CheckCircle2,
  AlertCircle,
  Loader2,
  ChevronDown,
  ChevronUp,
  Users,
  Home,
} from "lucide-react";

const LS_URL_KEY = "intercom-sync-unifi-url";
const LS_PREFIX_KEY = "intercom-sync-unit-prefix";
const LS_SITE_KEY = "intercom-sync-site";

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

  const [unifiUrl, setUnifiUrl]     = useState(() => localStorage.getItem(LS_URL_KEY) ?? "");
  const [unitPrefix, setUnitPrefix] = useState(() => localStorage.getItem(LS_PREFIX_KEY) ?? "Unit");
  const [site, setSite]             = useState(() => localStorage.getItem(LS_SITE_KEY) ?? "default");

  const [isPreviewing, setIsPreviewing] = useState(false);
  const [preview, setPreview]           = useState<PreviewResult | null>(null);
  const [showAllUnits, setShowAllUnits] = useState(false);

  const [isSyncing, setIsSyncing]   = useState(false);
  const [progress, setProgress]     = useState<SyncProgress | null>(null);
  const [pollTimer, setPollTimer]   = useState<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    localStorage.setItem(LS_URL_KEY, unifiUrl);
  }, [unifiUrl]);
  useEffect(() => {
    localStorage.setItem(LS_PREFIX_KEY, unitPrefix);
  }, [unitPrefix]);
  useEffect(() => {
    localStorage.setItem(LS_SITE_KEY, site);
  }, [site]);

  // On mount: check if a job is already running (e.g. page reload mid-sync)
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
    return () => {
      if (pollTimer) clearInterval(pollTimer);
    };
  }, [pollTimer]);

  function startPolling() {
    const id = setInterval(async () => {
      try {
        const r = await fetch("/api/sync/intercom/progress");
        const data = await r.json() as SyncProgress;
        setProgress(data);
        if (!data.running) {
          clearInterval(id);
          setPollTimer(null);
          setIsSyncing(false);
          if (data.finishedAt) {
            const total = data.created + data.updated + data.failed;
            toast({
              title: data.failed === 0
                ? `Intercom sync complete — ${total} units processed`
                : `Intercom sync finished with ${data.failed} error${data.failed !== 1 ? "s" : ""}`,
              description: `${data.created} created · ${data.updated} updated · ${data.failed} failed`,
              variant: data.failed > 0 ? "destructive" : "default",
            });
          }
        }
      } catch {
        // ignore transient fetch errors during poll
      }
    }, POLL_INTERVAL);
    setPollTimer(id);
  }

  async function handlePreview() {
    setIsPreviewing(true);
    setPreview(null);
    try {
      const res = await fetch("/api/sync/intercom", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          unifiUrl: unifiUrl || "https://placeholder.example.com",
          unitPrefix,
          site,
          dryRun: true,
        }),
      });
      const data = await res.json() as { error?: string } & Partial<PreviewResult>;
      if (!res.ok) {
        toast({ title: data.error ?? "Preview failed", variant: "destructive" });
        return;
      }
      setPreview({
        totalUnits: data.totalUnits ?? 0,
        totalResidents: data.totalResidents ?? 0,
        skipped: data.skipped ?? 0,
        units: data.units ?? [],
      });
      setShowAllUnits(false);
    } catch {
      toast({ title: "Could not reach server", variant: "destructive" });
    } finally {
      setIsPreviewing(false);
    }
  }

  async function handleRunSync() {
    if (!unifiUrl) {
      toast({ title: "Tunnel URL is required to run a live sync", variant: "destructive" });
      return;
    }
    setIsSyncing(true);
    setProgress(null);
    try {
      const res = await fetch("/api/sync/intercom", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ unifiUrl, unitPrefix, site, dryRun: false }),
      });
      const data = await res.json() as { error?: string; totalUnits?: number };
      if (!res.ok) {
        toast({ title: data.error ?? "Failed to start sync", variant: "destructive" });
        setIsSyncing(false);
        return;
      }
      setProgress({
        running: true,
        created: 0,
        updated: 0,
        failed: 0,
        total: data.totalUnits ?? 0,
        errors: [],
        finishedAt: null,
      });
      toast({ title: `Sync started — ${data.totalUnits ?? "?"} units to process` });
      startPolling();
    } catch {
      toast({ title: "Could not start sync", variant: "destructive" });
      setIsSyncing(false);
    }
  }

  const completed = progress ? progress.created + progress.updated + progress.failed : 0;
  const pct = progress && progress.total > 0 ? Math.round((completed / progress.total) * 100) : 0;
  const visibleUnits = preview
    ? showAllUnits
      ? preview.units
      : preview.units.slice(0, 20)
    : [];

  return (
    <Layout>
      <div className="max-w-3xl space-y-6">
        {/* Header */}
        <div>
          <div className="flex items-center gap-2 mb-1">
            <PhoneCall className="h-5 w-5 text-primary" />
            <h1 className="text-2xl font-bold">Intercom Directory Sync</h1>
          </div>
          <p className="text-muted-foreground text-sm">
            Creates one intercom entry per unit so visitors see <strong>Unit 101</strong> instead of
            scrolling through individual resident names. Re-run any time residents move in or out.
          </p>
        </div>

        {/* Settings */}
        <Card>
          <CardHeader className="pb-4">
            <CardTitle className="text-base">Settings</CardTitle>
            <CardDescription>
              The tunnel URL is only needed for a live sync — Preview works without it.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="unifi-url">
                UniFi Tunnel URL
                <span className="ml-1 text-xs text-muted-foreground">(required for live sync)</span>
              </Label>
              <Input
                id="unifi-url"
                placeholder="https://xyz.ngrok-free.app"
                value={unifiUrl}
                onChange={(e) => setUnifiUrl(e.target.value)}
                disabled={isSyncing}
              />
              <p className="text-xs text-muted-foreground">
                The ngrok or Cloudflare Tunnel URL pointing at your UniFi controller.
              </p>
            </div>

            <div className="grid sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label htmlFor="unit-prefix">Unit prefix</Label>
                <Input
                  id="unit-prefix"
                  placeholder="Unit"
                  value={unitPrefix}
                  onChange={(e) => setUnitPrefix(e.target.value)}
                  disabled={isSyncing}
                />
                <p className="text-xs text-muted-foreground">
                  Prepended to bare numbers (e.g. "101" → "Unit 101"). Leave blank to use the raw unit number.
                </p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="site">Site slug</Label>
                <Input
                  id="site"
                  placeholder="default"
                  value={site}
                  onChange={(e) => setSite(e.target.value)}
                  disabled={isSyncing}
                />
                <p className="text-xs text-muted-foreground">
                  UniFi site slug — leave as "default" unless you have multiple sites.
                </p>
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Actions */}
        <div className="flex flex-wrap gap-3">
          <Button
            variant="outline"
            onClick={() => void handlePreview()}
            disabled={isPreviewing || isSyncing}
            className="gap-2"
          >
            {isPreviewing
              ? <Loader2 className="h-4 w-4 animate-spin" />
              : <Eye className="h-4 w-4" />}
            {isPreviewing ? "Loading preview…" : "Preview units"}
          </Button>

          <Button
            onClick={() => void handleRunSync()}
            disabled={isSyncing || isPreviewing || !unifiUrl}
            className="gap-2"
          >
            {isSyncing
              ? <Loader2 className="h-4 w-4 animate-spin" />
              : <Play className="h-4 w-4" />}
            {isSyncing ? "Syncing…" : "Run sync"}
          </Button>

          {!unifiUrl && (
            <p className="text-xs text-muted-foreground self-center">
              Enter a tunnel URL to enable live sync
            </p>
          )}
        </div>

        {/* Progress / Result */}
        {progress && (
          <Card className={progress.failed > 0 && !progress.running ? "border-destructive/40" : ""}>
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between">
                <CardTitle className="text-base flex items-center gap-2">
                  {progress.running ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin text-blue-500" />
                      Sync in progress…
                    </>
                  ) : progress.failed === 0 ? (
                    <>
                      <CheckCircle2 className="h-4 w-4 text-green-500" />
                      Sync complete
                    </>
                  ) : (
                    <>
                      <AlertCircle className="h-4 w-4 text-destructive" />
                      Sync finished with errors
                    </>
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

              <div className="grid grid-cols-4 gap-3 text-center">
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
                      <div
                        key={i}
                        className="text-xs bg-destructive/10 text-destructive rounded p-2 break-words"
                      >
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
                    <Home className="h-3 w-3" />
                    {preview.totalUnits} units
                  </Badge>
                  <Badge variant="outline" className="gap-1 text-xs">
                    <Users className="h-3 w-3" />
                    {preview.totalResidents} residents
                  </Badge>
                  {preview.skipped > 0 && (
                    <Badge variant="outline" className="text-xs text-amber-700 border-amber-300">
                      {preview.skipped} skipped (no unit set)
                    </Badge>
                  )}
                </div>
              </div>
              <CardDescription>
                This is what will be created or updated in the UniFi intercom directory.
              </CardDescription>
            </CardHeader>
            <CardContent className="p-0">
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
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
                          <Badge variant="secondary" className="text-xs tabular-nums">
                            {u.residentCount}
                          </Badge>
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
                    variant="ghost"
                    size="sm"
                    className="gap-1.5 text-xs w-full"
                    onClick={() => setShowAllUnits((v) => !v)}
                  >
                    {showAllUnits ? (
                      <>
                        <ChevronUp className="h-3.5 w-3.5" />
                        Show fewer
                      </>
                    ) : (
                      <>
                        <ChevronDown className="h-3.5 w-3.5" />
                        Show all {preview.units.length} units
                      </>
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
