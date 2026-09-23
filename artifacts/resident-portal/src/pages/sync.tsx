import { useState, useEffect } from "react";
import {
  useGetSyncStatus,
  getGetSyncStatusQueryKey,
  getGetEventPullStatusQueryKey,
  useGetRecentActivity,
  useListSites,
  useTestSiteConnection,
  useGetEventPullStatus,
  useTriggerEventPull,
} from "@workspace/api-client-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Layout } from "@/components/layout";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { Skeleton } from "@/components/ui/skeleton";
import {
  RefreshCw,
  ServerCrash,
  CheckCircle2,
  AlertCircle,
  Wifi,
  WifiOff,
  Server,
  ChevronDown,
  ChevronUp,
  Download,
  Terminal,
  Clock,
  Database,
  Activity,
  Square,
  WandSparkles,
  ScanLine,
  UserCheck,
} from "lucide-react";
import { Progress } from "@/components/ui/progress";
import { Badge } from "@/components/ui/badge";
import { ConsoleSyncProgress, type BulkSyncProgress } from "@/components/console-sync-progress";
import { useMemo } from "react";
import type { GetSyncStatusQueryResult, GetEventPullStatusQueryResult } from "@workspace/api-client-react";

type SiteSyncStatus = NonNullable<GetSyncStatusQueryResult>["sites"][number];
type SitePullStatus = NonNullable<GetEventPullStatusQueryResult>[number];

// ─── Event Pull Status Panel ──────────────────────────────────────────────────

function EventPullStatusPanel() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { data: pullStatuses, isLoading } = useGetEventPullStatus();
  const triggerMutation = useTriggerEventPull();

  const handlePull = async () => {
    try {
      await triggerMutation.mutateAsync();
      queryClient.invalidateQueries({ queryKey: getGetEventPullStatusQueryKey() });
      toast({ title: "Event pull started", description: "New events will appear within a few seconds." });
    } catch {
      toast({ title: "Failed to trigger pull", variant: "destructive" });
    }
  };

  const totalStored = pullStatuses?.reduce((sum, s) => sum + s.storedEventCount, 0) ?? 0;
  const totalPulled = pullStatuses?.reduce((sum, s) => sum + s.totalEventsPulled, 0) ?? 0;
  const hasError = pullStatuses?.some((s) => s.lastError) ?? false;
  const lastPull = pullStatuses
    ?.map((s) => s.lastPullAt)
    .filter(Boolean)
    .sort()
    .at(-1);

  return (
    <div>
      <div className="flex items-center justify-between mb-3">
        <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">
          Event Pull Pipeline
        </h2>
        <Button
          size="sm"
          variant="outline"
          onClick={handlePull}
          disabled={triggerMutation.isPending}
          className="gap-1.5 text-xs"
        >
          <Activity className={`w-3.5 h-3.5 ${triggerMutation.isPending ? "animate-pulse" : ""}`} />
          {triggerMutation.isPending ? "Pulling…" : "Pull Now"}
        </Button>
      </div>

      {isLoading ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {[1, 2, 3].map((i) => (
            <Card key={i}>
              <CardContent className="pt-4 space-y-2">
                <Skeleton className="h-4 w-32" />
                <Skeleton className="h-8 w-24" />
                <Skeleton className="h-3 w-full" />
              </CardContent>
            </Card>
          ))}
        </div>
      ) : !pullStatuses || pullStatuses.length === 0 ? (
        <Card className="border-dashed">
          <CardContent className="py-6 text-center text-sm text-muted-foreground">
            No active sites — configure sites first
          </CardContent>
        </Card>
      ) : (
        <>
          {/* Summary row */}
          <div className="grid grid-cols-3 gap-3 mb-4">
            <Card>
              <CardContent className="pt-4 text-center">
                <div className="text-2xl font-bold text-blue-600 dark:text-blue-400">{totalStored.toLocaleString()}</div>
                <div className="text-xs text-muted-foreground mt-1">Events stored</div>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="pt-4 text-center">
                <div className="text-2xl font-bold">{totalPulled.toLocaleString()}</div>
                <div className="text-xs text-muted-foreground mt-1">Total pulled</div>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="pt-4 text-center">
                {hasError ? (
                  <div className="text-2xl font-bold text-destructive">!</div>
                ) : lastPull ? (
                  <div className="text-xs font-medium text-green-600 dark:text-green-400 pt-1.5">
                    {new Date(lastPull).toLocaleString()}
                  </div>
                ) : (
                  <div className="text-xs text-muted-foreground pt-1.5">Never pulled</div>
                )}
                <div className="text-xs text-muted-foreground mt-1">Last pull</div>
              </CardContent>
            </Card>
          </div>

          {/* Per-site cards */}
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {pullStatuses.map((site: SitePullStatus) => (
              <Card key={site.siteId} className={site.lastError ? "border-destructive/40" : ""}>
                <CardHeader className="pb-2 pt-4">
                  <div className="flex items-center gap-2">
                    <Database className="w-4 h-4 text-muted-foreground shrink-0" />
                    <CardTitle className="text-sm truncate">{site.siteName}</CardTitle>
                  </div>
                </CardHeader>
                <CardContent className="space-y-2 pb-4">
                  {!site.tokenConfigured && (
                    <div className="text-xs text-amber-700 dark:text-amber-400">
                      No API token — pull disabled
                    </div>
                  )}
                  <div className="flex justify-between text-xs">
                    <span className="text-muted-foreground">Stored events</span>
                    <span className="font-semibold">{site.storedEventCount.toLocaleString()}</span>
                  </div>
                  <div className="flex justify-between text-xs">
                    <span className="text-muted-foreground">Total pulled</span>
                    <span className="font-semibold">{site.totalEventsPulled.toLocaleString()}</span>
                  </div>
                  {site.lastPullAt && (
                    <div className="flex items-center gap-1 text-xs text-muted-foreground">
                      <Clock className="w-3 h-3 shrink-0" />
                      <span>{new Date(site.lastPullAt).toLocaleString()}</span>
                    </div>
                  )}
                  {!site.lastPullAt && (
                    <div className="text-xs text-muted-foreground italic">Not pulled yet</div>
                  )}
                  {site.lastError && (
                    <div className="text-xs text-destructive bg-destructive/10 rounded p-1.5 mt-1 break-words">
                      {site.lastError.slice(0, 120)}
                    </div>
                  )}
                </CardContent>
              </Card>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

// ─── Site Health Card ─────────────────────────────────────────────────────────

function SiteHealthCard({ site, job, progressUnavailable, syncBusy }: {
  site: SiteSyncStatus;
  job?: BulkSyncProgress;
  progressUnavailable: boolean;
  syncBusy: boolean;
}) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const testMutation = useTestSiteConnection();
  const [testResult, setTestResult] = useState<{ connected: boolean; message: string } | null>(null);
  const [isTesting, setIsTesting] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);

  const handleTest = async () => {
    setIsTesting(true);
    setTestResult(null);
    try {
      const result = await testMutation.mutateAsync({ siteId: site.siteId });
      setTestResult({ connected: result.connected, message: result.message });
      toast({
        title: result.connected ? `${site.siteName} — Connected` : `${site.siteName} — Unreachable`,
        description: result.message,
        variant: result.connected ? "default" : "destructive",
      });
    } catch {
      setTestResult({ connected: false, message: "Test failed — check bridge connection" });
      toast({ title: "Connection test failed", variant: "destructive" });
    } finally {
      setIsTesting(false);
    }
  };

  const handleSyncSite = async () => {
    setIsSyncing(true);
    try {
      const res = await fetch(`/api/sync/residents?siteSlug=${encodeURIComponent(site.siteSlug)}`, { method: "POST" });
      if (!res.ok) {
        const data = await res.json() as { error?: string };
        toast({ title: data.error ?? "Sync failed", variant: "destructive" });
        return;
      }
      const result = await res.json() as { alreadySynced?: boolean; total?: number };
      await queryClient.invalidateQueries({ queryKey: ["sync-job-progress"] });
      queryClient.invalidateQueries({ queryKey: getGetSyncStatusQueryKey() });
      toast(result.alreadySynced || result.total === 0
        ? { title: "Nothing to sync", description: `${site.siteName} has no residents queued for this sync.` }
        : { title: `Syncing ${site.siteName}…`, description: "Progress updates automatically below." });
    } catch {
      toast({ title: "Could not start sync", variant: "destructive" });
    } finally {
      setIsSyncing(false);
    }
  };

  const connectionStatus =
    testResult !== null
      ? testResult.connected
      : site.tokenConfigured
        ? null
        : false;

  return (
    <Card className="flex flex-col">
      <CardHeader className="pb-3">
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Server className="w-4 h-4 text-muted-foreground shrink-0" />
            <CardTitle className="text-sm font-semibold truncate">{site.siteName}</CardTitle>
          </div>
          {connectionStatus === true && (
            <Badge variant="outline" className="text-green-700 border-green-300 bg-green-50 dark:text-green-400 dark:border-green-700 dark:bg-green-950/20 shrink-0 text-xs">
              <Wifi className="w-3 h-3 mr-1" /> Online
            </Badge>
          )}
          {connectionStatus === false && (
            <Badge variant="outline" className="text-red-700 border-red-300 bg-red-50 dark:text-red-400 dark:border-red-700 dark:bg-red-950/20 shrink-0 text-xs">
              <WifiOff className="w-3 h-3 mr-1" /> Offline
            </Badge>
          )}
          {connectionStatus === null && site.tokenConfigured && (
            <Badge variant="outline" className="text-muted-foreground shrink-0 text-xs">
              Not tested
            </Badge>
          )}
        </div>
        <CardDescription className="text-xs mt-1">
          {site.host}:{site.port}
          {site.bridgeHost && (
            <span className="block text-blue-600 dark:text-blue-400 truncate">
              via {site.bridgeHost}
            </span>
          )}
        </CardDescription>
      </CardHeader>

      <CardContent className="flex-1 space-y-4">
        <ConsoleSyncProgress siteId={site.siteId} job={job} unavailable={progressUnavailable} />
        {!site.tokenConfigured && (
          <div className="flex items-start gap-2 text-xs p-2 rounded-md bg-amber-50 text-amber-800 dark:bg-amber-950/20 dark:text-amber-400 border border-amber-200 dark:border-amber-800/50">
            <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
            <span>API token not set in Secrets</span>
          </div>
        )}
        {!site.bridgeHost && site.tokenConfigured && (
          <div className="flex items-start gap-2 text-xs p-2 rounded-md bg-slate-50 text-slate-600 dark:bg-slate-800/30 dark:text-slate-400 border border-slate-200 dark:border-slate-700">
            <Terminal className="w-3.5 h-3.5 mt-0.5 shrink-0" />
            <span>No bridge configured — set bridge URL in site settings</span>
          </div>
        )}

        {testResult && (
          <div className={`text-xs p-2 rounded-md border ${testResult.connected ? "bg-green-50 text-green-800 border-green-200 dark:bg-green-950/20 dark:text-green-400 dark:border-green-800/50" : "bg-red-50 text-red-800 border-red-200 dark:bg-red-950/20 dark:text-red-400 dark:border-red-800/50"}`}>
            {testResult.message}
          </div>
        )}

        <details className="text-xs">
          <summary className="cursor-pointer text-muted-foreground">Saved sync results — all eligible residents</summary>
        <div className="mt-2 grid grid-cols-2 gap-2 bg-slate-50 dark:bg-slate-900/50 p-2 rounded-lg border border-slate-100 dark:border-slate-800">
          <div className="col-span-2 text-[10px] text-muted-foreground text-center font-medium uppercase tracking-wider mb-1">
            Recorded Sync Push History
          </div>
          <div className="text-center">
            <div className="text-lg font-bold text-green-600 dark:text-green-500">{site.synced}</div>
            <div className="text-xs text-muted-foreground">Pushed</div>
          </div>
          <div className="text-center">
            <div className="text-lg font-bold text-destructive">{site.error}</div>
            <div className="text-xs text-muted-foreground">Errors</div>
          </div>
          <div className="text-center">
            <div className="text-lg font-bold text-yellow-600 dark:text-yellow-500">{site.pending}</div>
            <div className="text-xs text-muted-foreground">Pending</div>
          </div>
          <div className="text-center">
            <div className="text-lg font-bold text-muted-foreground">{site.notSynced}</div>
            <div className="text-xs text-muted-foreground">Not Pushed</div>
          </div>
        </div>

        {site.lastSyncAt && (
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground mt-2">
            <Clock className="w-3 h-3" />
            <span>Last recorded sync attempt: {new Date(site.lastSyncAt).toLocaleString()}</span>
          </div>
        )}
        </details>
      </CardContent>

      <div className="p-4 pt-0 flex gap-2">
        <Button
          size="sm"
          variant="outline"
          className="flex-1 text-xs"
          onClick={handleTest}
          disabled={isTesting || isSyncing || syncBusy || !site.tokenConfigured}
        >
          <Wifi className={`w-3.5 h-3.5 mr-1.5 ${isTesting ? "animate-pulse" : ""}`} />
          {isTesting ? "Testing…" : "Test"}
        </Button>
        <Button
          size="sm"
          className="flex-1 text-xs"
          onClick={() => void handleSyncSite()}
          disabled={isSyncing || isTesting || syncBusy || !site.tokenConfigured}
        >
          <RefreshCw className={`w-3.5 h-3.5 mr-1.5 ${isSyncing ? "animate-spin" : ""}`} />
          {isSyncing ? "Syncing…" : "Sync Site"}
        </Button>
      </div>
    </Card>
  );
}

// ─── Cloudflare Tunnel Setup Guide ────────────────────────────────────────────

function CloudflareTunnelGuide() {
  const [open, setOpen] = useState(false);

  return (
    <Card className="border-blue-200 dark:border-blue-800/50">
      <CardHeader
        className="pb-3 cursor-pointer select-none"
        onClick={() => setOpen((v) => !v)}
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Terminal className="w-5 h-5 text-blue-600 dark:text-blue-400" />
            <CardTitle className="text-base">Permanent Bridge Setup — Cloudflare Tunnel</CardTitle>
          </div>
          <div className="flex items-center gap-2">
            <Badge variant="outline" className="text-blue-700 border-blue-300 bg-blue-50 dark:text-blue-400 dark:border-blue-700 dark:bg-blue-950/20 text-xs">
              One-time setup
            </Badge>
            {open ? <ChevronUp className="w-4 h-4 text-muted-foreground" /> : <ChevronDown className="w-4 h-4 text-muted-foreground" />}
          </div>
        </div>
        <CardDescription>
          Run the bridge permanently on the PC at each location — replace ngrok with a free, stable Cloudflare Tunnel
        </CardDescription>
      </CardHeader>

      {open && (
        <CardContent className="space-y-5 pt-0">
          <div className="rounded-md bg-slate-950 dark:bg-black p-4 font-mono text-xs text-slate-300 space-y-1 overflow-x-auto whitespace-pre">
            <p className="text-slate-500"># Step 1 — Install Cloudflare Tunnel (once per PC)</p>
            <p className="text-yellow-300">curl -L https://pkg.cloudflare.com/cloudflare-main.gpg | sudo tee /usr/share/keyrings/cloudflare-main.gpg &gt;/dev/null</p>
            <p className="text-yellow-300">curl -L https://pkg.cloudflare.com/cloudflare-main.gpg | sudo gpg --dearmour -o /usr/share/keyrings/cloudflare-main.gpg</p>
            <p className="text-yellow-300">sudo apt install cloudflared</p>
            <br />
            <p className="text-slate-500"># Step 2 — Authenticate with Cloudflare (browser will open)</p>
            <p className="text-yellow-300">cloudflared tunnel login</p>
            <br />
            <p className="text-slate-500"># Step 3 — Create a named tunnel</p>
            <p className="text-yellow-300">cloudflared tunnel create harpers-palmetto   <span className="text-slate-500"># for Palmetto PC</span></p>
            <p className="text-yellow-300">cloudflared tunnel create harpers-pool-barn  <span className="text-slate-500"># for Pool Barn PC</span></p>
            <br />
            <p className="text-slate-500"># Step 4 — Download the bridge script</p>
            <p className="text-yellow-300">mkdir -p ~/resisync-bridge && cd ~/resisync-bridge</p>
            <p className="text-yellow-300">{"# Download via the button below, or use curl:"}</p>
            <p className="text-yellow-300">{"curl -O " + window.location.origin + "/api/sync/download/bridge && mv bridge start.js"}</p>
            <br />
            <p className="text-slate-500"># Step 5 — Route a DNS hostname to your tunnel (needs a domain in your Cloudflare account)</p>
            <p className="text-yellow-300">cloudflared tunnel route dns harpers-palmetto bridge.palmetto.harperspreserve.com</p>
            <p className="text-yellow-300">cloudflared tunnel route dns harpers-pool-barn bridge.poolbarn.harperspreserve.com</p>
            <br />
            <p className="text-slate-500"># Step 6 — Run the bridge + Cloudflare Tunnel together (Palmetto PC)</p>
            <p className="text-green-400">node start.js \</p>
            <p className="text-green-400">  --cloudflare harpers-palmetto \</p>
            <p className="text-green-400">  --site palmetto-fabric:192.168.1.1:443 \</p>
            <p className="text-green-400">  --site palmetto-nvr:192.168.1.107:12445</p>
            <br />
            <p className="text-slate-500"># Step 6 — Run the bridge + Cloudflare Tunnel together (Pool Barn PC)</p>
            <p className="text-green-400">node start.js \</p>
            <p className="text-green-400">  --cloudflare harpers-pool-barn \</p>
            <p className="text-green-400">  --site pool-barn-nvr:192.168.2.71:12445 \</p>
            <p className="text-green-400">  --site pool-barn-fabric:192.168.2.1:443</p>
            <br />
            <p className="text-slate-500"># Step 7 — Install cloudflared as a service so it restarts on reboot</p>
            <p className="text-yellow-300">sudo cloudflared service install   <span className="text-slate-500"># Linux</span></p>
            <p className="text-yellow-300">cloudflared service install         <span className="text-slate-500"># Windows (run as Admin)</span></p>
          </div>

          <div className="grid sm:grid-cols-2 gap-4 text-sm">
            <div className="space-y-2">
              <h4 className="font-semibold">After setup</h4>
              <ul className="space-y-1.5 text-muted-foreground">
                <li className="flex gap-2">
                  <CheckCircle2 className="w-4 h-4 text-green-500 shrink-0 mt-0.5" />
                  <span>Update each site's Bridge Host in Settings → Sites with the Cloudflare Tunnel hostname</span>
                </li>
                <li className="flex gap-2">
                  <CheckCircle2 className="w-4 h-4 text-green-500 shrink-0 mt-0.5" />
                  <span>Click <strong>Test Connection</strong> on each site card above to verify</span>
                </li>
                <li className="flex gap-2">
                  <CheckCircle2 className="w-4 h-4 text-green-500 shrink-0 mt-0.5" />
                  <span>The tunnel URL never changes — no more updating ngrok domains</span>
                </li>
              </ul>
            </div>
            <div className="space-y-2">
              <h4 className="font-semibold">Download bridge script</h4>
              <p className="text-muted-foreground text-xs">
                The bridge is a lightweight Node.js proxy — no dependencies except Node.js itself.
                Drop it on any PC on the HOA network.
              </p>
              <a href="/api/sync/download/bridge" download="start.js">
                <Button size="sm" variant="outline" className="gap-2">
                  <Download className="w-3.5 h-3.5" />
                  Download start.js
                </Button>
              </a>
            </div>
          </div>
        </CardContent>
      )}
    </Card>
  );
}

// ─── Main Sync Center ─────────────────────────────────────────────────────────

interface TexasPlateCleanupPreview {
  count: number;
  safeCount?: number;
  collisionGroupCount?: number;
  conflictingSpacedVehicleCount?: number;
  vehicles: Array<{
    vehicleId: number;
    residentId: number;
    residentName: string;
    originalPlate: string;
    correctedPlate: string;
    canSync: boolean;
  }>;
  collisions?: Array<{
    compactPlate: string;
    vehicles: Array<{
      vehicleId: number;
      residentId: number;
      residentName: string;
      storedPlate: string;
      address: string | null;
    }>;
  }>;
}

interface TexasPlateCorrectionStatus {
  correctedVehicleCount: number;
  pendingVehicleCount: number;
  totalVehicleCount: number;
  affectedResidentCount: number;
  pendingResidentCount: number;
  residentIds: number[];
  affectedResidents: AffectedPlateResident[];
  sites: Array<{
    siteId: number;
    siteName: string;
    siteSlug: string;
    synced: number;
    pending: number;
    error: number;
    notSynced: number;
    lastError: string | null;
    lastSyncAt: string | null;
  }>;
}

interface AffectedPlateResident {
  residentId: number;
  residentName: string;
  correctedAt: string | null;
  readyToSync: boolean;
  siteStatuses: Array<{
    siteId: number;
    siteName: string;
    siteSlug: string;
    status: "synced" | "pending" | "error" | "not_synced";
    syncError: string | null;
    syncedAt: string | null;
  }>;
  vehicles: Array<{
    vehicleId: number;
    licensePlate: string;
    originalPlate: string | null;
    correctedPlate: string;
    isCorrected: boolean;
  }>;
}

function AffectedPlateResidentsList({
  residents,
  sites,
  isSyncing,
  syncingResidentId,
  syncingSiteSlug,
  onSync,
}: {
  residents: AffectedPlateResident[];
  sites: Array<Pick<SiteSyncStatus, "siteName" | "siteSlug">>;
  isSyncing: boolean;
  syncingResidentId: number | null;
  syncingSiteSlug: string | null;
  onSync: (resident: AffectedPlateResident, siteSlug?: string) => void;
}) {
  return (
    <div className="rounded-md border bg-background/80 divide-y">
      <div className="px-3 py-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        Residents still needing sync ({residents.length})
      </div>
      {residents.length === 0 ? (
        <div className="px-3 py-3 text-sm font-medium text-green-700 dark:text-green-400">
          All affected residents are synced to the required sites.
        </div>
      ) : (
        residents.map((resident) => {
          const residentSiteStatuses = resident.siteStatuses ?? [];
          const allSitesSynced =
            sites.length > 0 &&
            sites.every((site) =>
              residentSiteStatuses.some(
                (status) => status.siteSlug === site.siteSlug && status.status === "synced",
              ),
            );
          const anySiteFailed = residentSiteStatuses.some((status) => status.status === "error");
          const allSitesClassName = allSitesSynced
            ? "border-green-600 bg-green-50 text-green-800 hover:bg-green-100 dark:border-green-500 dark:bg-green-950/40 dark:text-green-300"
            : anySiteFailed
              ? "border-red-600 bg-red-50 text-red-800 hover:bg-red-100 dark:border-red-500 dark:bg-red-950/40 dark:text-red-300"
              : "";

          return (
            <div
              key={resident.residentId}
              className="flex flex-col gap-2 px-3 py-3 sm:flex-row sm:items-center sm:justify-between"
            >
            <div className="min-w-0">
              <div className="font-medium">{resident.residentName}</div>
              <div className="text-xs text-muted-foreground">
                Resident #{resident.residentId} · Plates:{" "}
                <span className="font-mono text-foreground">
                  {resident.vehicles.map((vehicle) => vehicle.licensePlate).join(", ")}
                </span>
                {!resident.readyToSync && (
                  <span className="ml-2 text-amber-700 dark:text-amber-400">· fix formatting first</span>
                )}
              </div>
            </div>
            <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
              <Button
                size="sm"
                variant="outline"
                className={allSitesClassName}
                disabled={!resident.readyToSync || isSyncing || syncingResidentId !== null}
                onClick={() => onSync(resident)}
                data-testid={`btn-sync-plate-resident-${resident.residentId}`}
              >
                {allSitesSynced ? (
                  <CheckCircle2 className="mr-2 h-4 w-4" />
                ) : anySiteFailed ? (
                  <AlertCircle className="mr-2 h-4 w-4" />
                ) : (
                  <RefreshCw className={`mr-2 h-4 w-4 ${syncingResidentId === resident.residentId && syncingSiteSlug === null ? "animate-spin" : ""}`} />
                )}
                {syncingResidentId === resident.residentId && syncingSiteSlug === null
                  ? "Starting…"
                  : resident.readyToSync
                    ? "All sites"
                    : "Fix formatting first"}
              </Button>
              {resident.readyToSync && sites.map((site) => {
                const siteStatus = residentSiteStatuses.find((status) => status.siteSlug === site.siteSlug);
                const succeeded = siteStatus?.status === "synced";
                const failed = siteStatus?.status === "error";
                const statusClassName = succeeded
                  ? "border-green-600 bg-green-50 text-green-800 hover:bg-green-100 dark:border-green-500 dark:bg-green-950/40 dark:text-green-300"
                  : failed
                    ? "border-red-600 bg-red-50 text-red-800 hover:bg-red-100 dark:border-red-500 dark:bg-red-950/40 dark:text-red-300"
                    : "border-input";
                const title = failed && siteStatus.syncError
                  ? `${site.siteName}: ${siteStatus.syncError}`
                  : succeeded
                    ? `${site.siteName}: successfully synced`
                    : `Sync ${resident.residentName} to ${site.siteName} only`;

                return (
                  <Button
                    key={site.siteSlug}
                    size="sm"
                    variant="ghost"
                    className={`border ${statusClassName}`}
                    disabled={isSyncing || syncingResidentId !== null}
                    onClick={() => onSync(resident, site.siteSlug)}
                    title={title}
                    data-testid={`btn-sync-plate-resident-${resident.residentId}-${site.siteSlug}`}
                  >
                    {succeeded ? (
                      <CheckCircle2 className="mr-2 h-3.5 w-3.5" />
                    ) : failed ? (
                      <AlertCircle className="mr-2 h-3.5 w-3.5" />
                    ) : (
                      <RefreshCw className={`mr-2 h-3.5 w-3.5 ${syncingResidentId === resident.residentId && syncingSiteSlug === site.siteSlug ? "animate-spin" : ""}`} />
                    )}
                    {site.siteName.replace(/ NVR$/, "")}
                  </Button>
                );
              })}
            </div>
          </div>
          );
        })
      )}
    </div>
  );
}

interface PlateCollisionReview {
  count: number;
  vehicleCount: number;
  groups: Array<{
    normalizedPlate: string;
    vehicles: Array<{
      vehicleId: number;
      residentId: number;
      residentName: string;
      storedPlate: string;
      address: string | null;
      isMalformed: boolean;
    }>;
  }>;
}

interface FailedSyncRun {
  runId: string;
  startedAt: string;
  finishedAt: string;
  failedAttemptCount: number;
  failedResidentCount: number;
  failedResidents: Array<{
    residentId: number;
    residentName: string;
    firstFailedAt: string;
    lastFailedAt: string;
    attemptCount: number;
    errors: string[];
  }>;
}

export default function SyncCenter() {
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const { data: status, isLoading: isStatusLoading } = useGetSyncStatus();
  const { data: activity, isLoading: isActivityLoading } = useGetRecentActivity({ limit: 20 });
  const { data: sites, isLoading: isSitesLoading } = useListSites();

  // ── Background job tracking ──────────────────────────────────────────────────
  const [jobActive, setJobActive] = useState(false);
  const [isForce, setIsForce] = useState(false);
  const [isStarting, setIsStarting] = useState(false);
  const [isFixingTexasPlates, setIsFixingTexasPlates] = useState(false);
  const [isFixingPlateSpaces, setIsFixingPlateSpaces] = useState(false);
  const [syncingPlateResidentId, setSyncingPlateResidentId] = useState<number | null>(null);
  const [syncingPlateSiteSlug, setSyncingPlateSiteSlug] = useState<string | null>(null);
  const [showPlateSpacingSyncPicker, setShowPlateSpacingSyncPicker] = useState(false);
  const [plateSpacingSyncAllSites, setPlateSpacingSyncAllSites] = useState(true);
  const [selectedPlateSpacingSiteSlugs, setSelectedPlateSpacingSiteSlugs] = useState<Set<string>>(new Set());
  const [resolvingPlateOwnerId, setResolvingPlateOwnerId] = useState<number | null>(null);
  const [isRetryingEastGate, setIsRetryingEastGate] = useState(false);
  const [isRetryingBothGates, setIsRetryingBothGates] = useState(false);
  const [bothGateSite, setBothGateSite] = useState<string | null>(null);

  const { data: texasPlateCleanup, isLoading: isTexasPlateCleanupLoading } = useQuery<TexasPlateCleanupPreview>({
    queryKey: ["texas-plate-cleanup-preview"],
    queryFn: async () => {
      const res = await fetch("/api/vehicles/texas-prefix-cleanup");
      if (!res.ok) throw new Error("Failed to load Texas plate cleanup preview");
      return res.json() as Promise<TexasPlateCleanupPreview>;
    },
    staleTime: 30_000,
  });

  const { data: texasPlateCorrection, isLoading: isTexasPlateCorrectionLoading } = useQuery<TexasPlateCorrectionStatus>({
    queryKey: ["texas-plate-correction-status"],
    queryFn: async () => {
      const res = await fetch("/api/sync/texas-plate-correction");
      if (!res.ok) throw new Error("Failed to load Texas plate correction status");
      return res.json() as Promise<TexasPlateCorrectionStatus>;
    },
    staleTime: 30_000,
  });

  const { data: plateSpacingCleanup, isLoading: isPlateSpacingCleanupLoading } = useQuery<TexasPlateCleanupPreview>({
    queryKey: ["plate-spacing-cleanup-preview"],
    queryFn: async () => {
      const res = await fetch("/api/vehicles/plate-spacing-cleanup");
      if (!res.ok) throw new Error("Failed to load plate spacing cleanup preview");
      return res.json() as Promise<TexasPlateCleanupPreview>;
    },
    staleTime: 30_000,
  });

  const { data: plateSpacingCorrection, isLoading: isPlateSpacingCorrectionLoading } = useQuery<TexasPlateCorrectionStatus>({
    queryKey: ["plate-spacing-correction-status"],
    queryFn: async () => {
      const res = await fetch("/api/sync/plate-spacing-correction");
      if (!res.ok) throw new Error("Failed to load plate spacing correction status");
      return res.json() as Promise<TexasPlateCorrectionStatus>;
    },
    staleTime: 30_000,
  });

  const { data: plateCollisions, isLoading: isPlateCollisionsLoading } = useQuery<PlateCollisionReview>({
    queryKey: ["plate-collision-review"],
    queryFn: async () => {
      const res = await fetch("/api/vehicles/plate-collisions");
      if (!res.ok) throw new Error("Failed to load plate ownership collisions");
      return res.json() as Promise<PlateCollisionReview>;
    },
    staleTime: 15_000,
  });

  const { data: failedPlateSyncRun, isLoading: isFailedPlateSyncRunLoading } = useQuery<FailedSyncRun>({
    queryKey: ["failed-plate-sync-run"],
    queryFn: async () => {
      const res = await fetch("/api/sync/failure-runs/plate-correction");
      if (!res.ok) throw new Error("Failed to load the plate-correction sync record");
      return res.json() as Promise<FailedSyncRun>;
    },
    staleTime: 60_000,
  });

  const { data: jobProgress, isError: progressUnavailable } = useQuery<BulkSyncProgress>({
    queryKey: ["sync-job-progress"],
    queryFn: async () => {
      const res = await fetch("/api/sync/residents/progress");
      if (!res.ok) throw new Error("Failed to fetch progress");
      return res.json() as Promise<BulkSyncProgress>;
    },
    // Always poll so the bar is visible even after a page reload mid-sync.
    refetchInterval: 3000,
  });

  // When a running job transitions to complete, show toast + refresh status
  useEffect(() => {
    if (!jobActive) return;
    if (!jobProgress || jobProgress.running) return;
    setJobActive(false);
    queryClient.invalidateQueries({ queryKey: getGetSyncStatusQueryKey() });
    queryClient.invalidateQueries({ queryKey: ["texas-plate-correction-status"] });
    queryClient.invalidateQueries({ queryKey: ["plate-spacing-correction-status"] });
    if (!jobProgress.id) {
      toast({
        title: "Previous sync progress is unavailable",
        description: "The server no longer has this run. Saved sync results remain available; this is not confirmation that the sync completed.",
      });
    } else if (jobProgress.status === "stopped" || jobProgress.status === "failed") {
      toast({
        title: jobProgress.status === "failed" ? "Sync stopped after an error" : "Sync stopped",
        description: `${jobProgress.completed} of ${jobProgress.total} residents processed. Unprocessed residents were not marked complete.`,
        variant: jobProgress.status === "failed" ? "destructive" : "default",
      });
    } else if (jobProgress.alreadySynced || jobProgress.total === 0) {
      toast({
        title: "Nothing to sync",
        description: "All residents are already synced. Use Force Re-sync to push everyone again.",
      });
    } else {
      toast({
        title: jobProgress.force ? "Force re-sync finished" : "Sync finished",
        description: `${jobProgress.succeeded} succeeded · ${jobProgress.failed} failed · ${jobProgress.total} total`,
      });
    }
  }, [jobProgress?.running]);

  // Refresh correction lists after each resident finishes so successful
  // all-site syncs disappear immediately while failures remain actionable.
  useEffect(() => {
    if (!jobProgress?.running || (jobProgress.completed ?? 0) === 0) return;
    queryClient.invalidateQueries({ queryKey: ["texas-plate-correction-status"] });
    queryClient.invalidateQueries({ queryKey: ["plate-spacing-correction-status"] });
    queryClient.invalidateQueries({ queryKey: getGetSyncStatusQueryKey() });
  }, [jobProgress?.completed, jobProgress?.running]);

  // Auto-activate when we detect a running job we didn't start in this session.
  useEffect(() => {
    if (jobProgress?.running && !jobActive) {
      setJobActive(true);
    }
  }, [jobProgress?.running]);

  const startBulkSync = async (force: boolean) => {
    setIsStarting(true);
    try {
      const res = await fetch(`/api/sync/residents${force ? "?force=true" : ""}`, { method: "POST" });
      const data = await res.json() as BulkSyncProgress & { error?: string };
      if (!res.ok) {
        toast({ title: data.error ?? "Sync failed", variant: "destructive" });
        return;
      }
      if (data.alreadySynced || data.total === 0) {
        toast({
          title: "Nothing to sync",
          description: "All residents are already synced. Use Force Re-sync to push everyone again.",
        });
        return;
      }
      setIsForce(force);
      setJobActive(true);
      queryClient.invalidateQueries({ queryKey: ["sync-job-progress"] });
      toast({
        title: force ? "Force re-sync started" : "Bulk sync started",
        description: `Syncing ${data.total} residents in the background — progress updates every 3 seconds.`,
      });
    } catch {
      toast({ title: "Could not start sync", variant: "destructive" });
    } finally {
      setIsStarting(false);
    }
  };

  // Running if the server says so, or if we just fired the request and haven't heard back yet.
  const stopSync = async () => {
    try {
      const response = await fetch("/api/sync/residents", { method: "DELETE" });
      if (!response.ok) throw new Error("Could not stop sync");
      queryClient.invalidateQueries({ queryKey: ["sync-job-progress"] });
      toast({ title: "Stopping sync", description: "The current resident will finish before the job stops." });
    } catch {
      toast({ title: "Could not stop sync", variant: "destructive" });
    }
  };

  const fixTexasPlatePrefixes = async () => {
    const count = texasPlateCleanup?.count ?? 0;
    if (count === 0) {
      toast({ title: "No Texas plate prefixes need correction" });
      return;
    }
    if (!window.confirm(
      `Correct ${count} Texas plate ${count === 1 ? "record" : "records"} and re-sync the affected residents to UniFi? Only values beginning with TX followed by a space or hyphen will be changed.`,
    )) {
      return;
    }

    setIsFixingTexasPlates(true);
    try {
      const cleanupRes = await fetch("/api/vehicles/texas-prefix-cleanup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ apply: true }),
      });
      const cleanup = await cleanupRes.json() as { corrected?: number; residentIds?: number[]; error?: string };
      if (!cleanupRes.ok) {
        toast({ title: cleanup.error ?? "Could not correct Texas plate prefixes", variant: "destructive" });
        return;
      }

      const residentIds = cleanup.residentIds ?? [];
      if (residentIds.length === 0) {
        toast({
          title: `${cleanup.corrected ?? 0} plates corrected`,
          description: "No eligible active residents were available to re-sync automatically.",
        });
        return;
      }

      const syncRes = await fetch("/api/sync/residents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ residentIds }),
      });
      const sync = await syncRes.json() as BulkSyncProgress & { error?: string };
      if (!syncRes.ok) {
        toast({
          title: `${cleanup.corrected ?? 0} plates corrected`,
          description: sync.error ?? "Residents were marked pending; start a selected sync when no other sync is running.",
          variant: "destructive",
        });
        return;
      }

      setIsForce(false);
      setJobActive(true);
      toast({
        title: `${cleanup.corrected ?? 0} Texas plates corrected`,
        description: `Re-syncing ${residentIds.length} affected residents to UniFi now.`,
      });
    } catch {
      toast({ title: "Could not correct Texas plate prefixes", variant: "destructive" });
    } finally {
      setIsFixingTexasPlates(false);
      queryClient.invalidateQueries({ queryKey: ["texas-plate-cleanup-preview"] });
      queryClient.invalidateQueries({ queryKey: getGetSyncStatusQueryKey() });
      queryClient.invalidateQueries({ queryKey: ["sync-job-progress"] });
    }
  };

  const fixPlateSpaces = async (siteSlugs?: string[], destinationConfirmed = false) => {
    const count = plateSpacingCleanup?.count ?? 0;
    const collisionGroupCount = plateSpacingCleanup?.collisionGroupCount ?? 0;
    const conflictingSpacedVehicleCount = plateSpacingCleanup?.conflictingSpacedVehicleCount ?? 0;
    const safeCount = plateSpacingCleanup?.safeCount ?? count;
    let residentIds = plateSpacingCorrection?.residentIds ?? [];
    let corrected = 0;

    if (safeCount > 0) {
      if (!window.confirm(
        `Remove spaces and hyphens from ${safeCount} stored license plate values and re-sync the affected residents across every active UniFi site? ${conflictingSpacedVehicleCount > 0 ? `${conflictingSpacedVehicleCount} records are also in ownership-collision groups; their formatting will be corrected without changing ownership.` : ""} The vehicle state field will not be changed.`,
      )) {
        return;
      }
    } else if (count === 0 && !destinationConfirmed) {
      if (residentIds.length === 0) {
        toast({ title: "No plate formatting corrections need to be synced" });
        return;
      }
      if (!window.confirm(
        `Re-sync ${residentIds.length} residents whose plate spaces were removed across every active UniFi site?`,
      )) {
        return;
      }
    }

    setIsFixingPlateSpaces(true);
    try {
      if (safeCount > 0) {
        const cleanupRes = await fetch("/api/vehicles/plate-spacing-cleanup", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ apply: true }),
        });
        const cleanup = await cleanupRes.json() as { corrected?: number; skipped?: number; residentIds?: number[]; error?: string };
        if (!cleanupRes.ok) {
          toast({ title: cleanup.error ?? "Could not remove license plate spaces", variant: "destructive" });
          return;
        }
        corrected = cleanup.corrected ?? 0;
        residentIds = cleanup.residentIds ?? [];
        if ((cleanup.skipped ?? 0) > 0) {
          toast({
            title: `${corrected} plate values normalized`,
            description: `${cleanup.skipped} duplicate plate records were left unchanged for review.`,
          });
        }
      }

      if (residentIds.length === 0) {
        toast({
          title: `${corrected} plate values normalized`,
          description: "No eligible active residents were available to re-sync automatically.",
        });
        return;
      }

      const siteQuery = siteSlugs?.map((slug) => `siteSlug=${encodeURIComponent(slug)}`).join("&");
      const syncRes = await fetch(`/api/sync/residents${siteQuery ? `?${siteQuery}` : ""}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ residentIds }),
      });
      const sync = await syncRes.json() as BulkSyncProgress & { error?: string };
      if (!syncRes.ok) {
        toast({
          title: corrected > 0 ? `${corrected} plate values normalized` : "Plate values are already normalized",
          description: sync.error ?? "Residents were marked pending; retry when no other sync is running.",
          variant: "destructive",
        });
        return;
      }

      setIsForce(false);
      setJobActive(true);
      toast({
        title: corrected > 0 ? `${corrected} plate values normalized` : "Plate re-sync started",
        description: siteSlugs && siteSlugs.length > 0
          ? `Re-syncing ${residentIds.length} affected residents to ${siteSlugs.length === 1
            ? plateSpacingCorrection?.sites.find((site) => site.siteSlug === siteSlugs[0])?.siteName ?? "the selected site"
            : `${siteSlugs.length} selected sites`}.`
          : `Re-syncing ${residentIds.length} affected residents across every active UniFi site.`,
      });
    } catch {
      toast({ title: "Could not normalize license plate formatting", variant: "destructive" });
    } finally {
      setIsFixingPlateSpaces(false);
      queryClient.invalidateQueries({ queryKey: ["plate-spacing-cleanup-preview"] });
      queryClient.invalidateQueries({ queryKey: ["plate-spacing-correction-status"] });
      queryClient.invalidateQueries({ queryKey: getGetSyncStatusQueryKey() });
      queryClient.invalidateQueries({ queryKey: ["sync-job-progress"] });
    }
  };

  const openPlateSpacingSyncPicker = () => {
    setPlateSpacingSyncAllSites(true);
    setSelectedPlateSpacingSiteSlugs(new Set());
    setShowPlateSpacingSyncPicker(true);
  };

  const confirmPlateSpacingSync = () => {
    const siteSlugs = plateSpacingSyncAllSites
      ? undefined
      : Array.from(selectedPlateSpacingSiteSlugs);
    setShowPlateSpacingSyncPicker(false);
    void fixPlateSpaces(siteSlugs, true);
  };

  const syncAffectedPlateResident = async (
    residentId: number,
    residentName: string,
    siteSlug?: string,
  ) => {
    setSyncingPlateResidentId(residentId);
    setSyncingPlateSiteSlug(siteSlug ?? null);
    try {
      const query = siteSlug ? `?siteSlug=${encodeURIComponent(siteSlug)}` : "";
      const res = await fetch(`/api/sync/residents${query}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ residentIds: [residentId] }),
      });
      const data = await res.json() as BulkSyncProgress & { error?: string };
      if (!res.ok) {
        toast({ title: data.error ?? `Could not sync ${residentName}`, variant: "destructive" });
        return;
      }
      setIsForce(false);
      setJobActive(true);
      toast({
        title: `Syncing ${residentName}`,
        description: siteSlug
          ? `The corrected plate is being sent to ${status?.sites.find((site) => site.siteSlug === siteSlug)?.siteName ?? "the selected UniFi site"} only.`
          : "The corrected plate is being sent to every active UniFi site.",
      });
    } catch {
      toast({ title: `Could not sync ${residentName}`, variant: "destructive" });
    } finally {
      setSyncingPlateResidentId(null);
      setSyncingPlateSiteSlug(null);
      queryClient.invalidateQueries({ queryKey: ["sync-job-progress"] });
      queryClient.invalidateQueries({ queryKey: ["plate-spacing-correction-status"] });
      queryClient.invalidateQueries({ queryKey: getGetSyncStatusQueryKey() });
    }
  };

  const confirmPlateOwner = async (
    normalizedPlate: string,
    vehicle: PlateCollisionReview["groups"][number]["vehicles"][number],
    duplicateCount: number,
  ) => {
    if (!window.confirm(
      `Confirm ${vehicle.residentName} as the owner of ${normalizedPlate}? This will remove the other ${duplicateCount} active vehicle ${duplicateCount === 1 ? "assignment" : "assignments"} and normalize the kept plate value. This cannot be undone from this screen.`,
    )) {
      return;
    }

    setResolvingPlateOwnerId(vehicle.vehicleId);
    try {
      const res = await fetch("/api/vehicles/plate-collisions/resolve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ normalizedPlate, vehicleId: vehicle.vehicleId }),
      });
      const data = await res.json() as { removedVehicleIds?: number[]; error?: string };
      if (!res.ok) {
        toast({
          title: data.error ?? "Could not confirm plate ownership",
          variant: "destructive",
        });
        return;
      }
      toast({
        title: `${vehicle.residentName} confirmed as owner of ${normalizedPlate}`,
        description: `${data.removedVehicleIds?.length ?? duplicateCount} duplicate vehicle assignments removed. The resident is pending sync.`,
      });
    } catch {
      toast({ title: "Could not confirm plate ownership", variant: "destructive" });
    } finally {
      setResolvingPlateOwnerId(null);
      queryClient.invalidateQueries({ queryKey: ["plate-collision-review"] });
      queryClient.invalidateQueries({ queryKey: ["plate-spacing-cleanup-preview"] });
      queryClient.invalidateQueries({ queryKey: ["texas-plate-cleanup-preview"] });
      queryClient.invalidateQueries({ queryKey: getGetSyncStatusQueryKey() });
    }
  };

  const retryEastGateTexasPlates = async () => {
    const residentIds = texasPlateCorrection?.residentIds ?? [];
    const eastGateSite = status?.sites.find((site) => {
      const key = `${site.siteName}${site.siteSlug}`.toLowerCase().replace(/[^a-z]/g, "");
      return key.includes("eastgate");
    });

    if (!eastGateSite) {
      toast({
        title: "East Gate site not found",
        description: "Check the configured UniFi site name and try again.",
        variant: "destructive",
      });
      return;
    }
    if (residentIds.length === 0) {
      toast({ title: "No corrected residents found", variant: "destructive" });
      return;
    }
    if (!window.confirm(
      `Re-sync ${residentIds.length} corrected residents to East Gate only? Their complete corrected vehicle lists will be sent to that site.`,
    )) {
      return;
    }

    setIsRetryingEastGate(true);
    try {
      const res = await fetch(`/api/sync/residents?siteSlug=${encodeURIComponent(eastGateSite.siteSlug)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ residentIds }),
      });
      const data = await res.json() as BulkSyncProgress & { error?: string; alreadySynced?: boolean };
      if (!res.ok) {
        toast({ title: data.error ?? "East Gate sync failed", variant: "destructive" });
        return;
      }
      if (data.alreadySynced || data.total === 0) {
        toast({ title: "East Gate already has these residents marked synced" });
        queryClient.invalidateQueries({ queryKey: ["texas-plate-correction-status"] });
        return;
      }

      setIsForce(false);
      setJobActive(true);
      toast({
        title: "East Gate re-sync started",
        description: `Re-syncing ${data.total} corrected residents to East Gate in the background.`,
      });
    } catch {
      toast({ title: "Could not start East Gate sync", variant: "destructive" });
    } finally {
      setIsRetryingEastGate(false);
    }
  };

  const retryBothGatesTexasPlates = async () => {
    const residentIds = texasPlateCorrection?.residentIds ?? [];
    const eastGateSite = status?.sites.find((site) => site.siteSlug === "east-gate-nvr");
    const westGateSite = status?.sites.find((site) => site.siteSlug === "west-gate-nvr");

    if (!eastGateSite || !westGateSite) {
      toast({
        title: "Both gate sites were not found",
        description: "Check the configured East Gate and West Gate NVR sites and try again.",
        variant: "destructive",
      });
      return;
    }
    if (residentIds.length === 0) {
      toast({ title: "No corrected residents found", variant: "destructive" });
      return;
    }
    if (!window.confirm(
      `Re-sync ${residentIds.length} corrected residents to East Gate and West Gate? Their complete corrected vehicle lists will be sent to both sites.`,
    )) {
      return;
    }

    setIsRetryingBothGates(true);
    setIsForce(false);

    try {
      const siteResults: BulkSyncProgress[] = [];

      for (const site of [eastGateSite, westGateSite]) {
        setBothGateSite(site.siteName);

        const res = await fetch(`/api/sync/residents?siteSlug=${encodeURIComponent(site.siteSlug)}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ residentIds }),
        });
        const data = await res.json() as BulkSyncProgress & {
          jobId?: string;
          error?: string;
        };

        if (!res.ok) {
          throw new Error(`${site.siteName}: ${data.error ?? "could not start sync"}`);
        }

        if (data.alreadySynced || data.total === 0) {
          siteResults.push(data);
          continue;
        }

        const jobId = data.jobId;
        if (!jobId) {
          throw new Error(`${site.siteName}: sync started without a job ID`);
        }

        let progress: BulkSyncProgress = { ...data, id: jobId };
        while (progress.running) {
          await new Promise((resolve) => setTimeout(resolve, 3000));
          const progressRes = await fetch("/api/sync/residents/progress");
          if (!progressRes.ok) {
            throw new Error(`${site.siteName}: could not read sync progress`);
          }
          progress = await progressRes.json() as BulkSyncProgress;
        }
        siteResults.push(progress);
      }

      const succeeded = siteResults.reduce((sum, result) => sum + result.succeeded, 0);
      const failed = siteResults.reduce((sum, result) => sum + result.failed, 0);
      toast({
        title: "Both gate re-sync complete",
        description: `${succeeded} site syncs succeeded · ${failed} failed across East Gate and West Gate.`,
        variant: failed > 0 ? "destructive" : "default",
      });
    } catch (error) {
      toast({
        title: "Both gate re-sync stopped",
        description: error instanceof Error ? error.message : "Could not complete the two-site re-sync.",
        variant: "destructive",
      });
    } finally {
      setIsRetryingBothGates(false);
      setBothGateSite(null);
      queryClient.invalidateQueries({ queryKey: ["texas-plate-correction-status"] });
      queryClient.invalidateQueries({ queryKey: getGetSyncStatusQueryKey() });
      queryClient.invalidateQueries({ queryKey: ["sync-job-progress"] });
    }
  };

  // Running if the server says so, or if we just fired the request and haven't heard back yet.
  const isSyncing = jobProgress?.running === true || (jobActive && !jobProgress) || isRetryingBothGates;
  const syncProgress = isSyncing && jobProgress && jobProgress.total > 0
    ? Math.round((jobProgress.completed / jobProgress.total) * 100)
    : 0;

  const total =
    (status?.synced ?? 0) +
    (status?.pending ?? 0) +
    (status?.error ?? 0) +
    (status?.notSynced ?? 0);
  const progressPercent = total > 0 ? ((status?.synced ?? 0) / total) * 100 : 0;

  const activeSiteCount = sites?.filter((s) => s.isActive).length ?? 0;

  return (
    <Layout>
      <div className="space-y-6 w-full min-w-0 max-w-5xl mx-auto">
        {/* Header */}
        <div className="flex flex-col sm:flex-row justify-between gap-4 items-start sm:items-center">
          <div>
            <h1 className="text-3xl font-bold tracking-tight">Sync Center</h1>
            <p className="text-muted-foreground text-sm mt-1">
              Sync resident data to your UniFi consoles and follow each console's progress.
            </p>
          </div>
          <div className="flex flex-col items-start sm:items-end gap-2 min-w-0">
            <div className="flex flex-wrap items-center gap-3">
              {isStatusLoading ? (
                <Skeleton className="h-6 w-32" />
              ) : status?.unifiConnected ? (
                <span className="inline-flex items-center px-3 py-1 rounded-full text-sm font-medium bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-300 border border-green-200 dark:border-green-800/50" data-testid="status-unifi-connected">
                  <CheckCircle2 className="w-4 h-4 mr-2" />
                  {activeSiteCount} {activeSiteCount === 1 ? "Site" : "Sites"} Active
                </span>
              ) : (
                <span className="inline-flex items-center px-3 py-1 rounded-full text-sm font-medium bg-destructive/10 text-destructive border border-destructive/20" data-testid="status-unifi-disconnected">
                  <ServerCrash className="w-4 h-4 mr-2" /> No Sites Configured
                </span>
              )}
              <Button
                onClick={() => void startBulkSync(false)}
                disabled={isSyncing || isStarting || !status?.unifiConnected}
                className="min-w-[140px]"
                data-testid="btn-bulk-sync"
              >
                <RefreshCw className={`w-4 h-4 mr-2 ${isSyncing && !isForce ? "animate-spin" : ""}`} />
                {isSyncing && !isForce ? "Syncing…" : isStarting ? "Starting…" : "Sync All Data"}
              </Button>
              <Button
                variant="outline"
                onClick={() => void startBulkSync(true)}
                disabled={isSyncing || isStarting || !status?.unifiConnected}
                className="min-w-[150px]"
                data-testid="btn-force-resync"
                title="Re-push every resident to UniFi, even those already marked Synced"
              >
                <RefreshCw className={`w-4 h-4 mr-2 ${isSyncing && isForce ? "animate-spin" : ""}`} />
                {isSyncing && isForce ? "Re-syncing…" : "Force Re-sync All"}
              </Button>
            </div>

            {/* Live progress bar — visible while a job is running */}
            {isSyncing && jobProgress && (
              <div className="w-full max-w-sm space-y-1">
                <div className="flex justify-between text-xs text-muted-foreground">
                  <span>{jobProgress.stopRequested ? "Stopping after the current resident…" : (isForce ? "Force re-syncing" : "Syncing") + " residents…"}</span>
                  <span>{jobProgress.completed}/{jobProgress.total} ({syncProgress}%)</span>
                </div>
                <Progress value={syncProgress} className="h-1.5" />
                <div className="flex items-center gap-3 text-xs">
                  <span className="text-green-600 dark:text-green-400">{jobProgress.succeeded} ok</span>
                  {jobProgress.failed > 0 && (
                    <span className="text-destructive">{jobProgress.failed} failed</span>
                  )}
                  <Button
                    size="sm"
                    variant="ghost"
                    className="ml-auto h-6 px-2 text-xs text-destructive hover:text-destructive hover:bg-destructive/10"
                    onClick={() => void stopSync()}
                    disabled={jobProgress.stopRequested}
                  >
                    <Square className="w-3 h-3 mr-1 fill-current" />
                    Stop
                  </Button>
                </div>
              </div>
            )}
          </div>
        </div>

        {!isPlateCollisionsLoading && (plateCollisions?.count ?? 0) > 0 && (
          <Card className="border-destructive/50 bg-destructive/5">
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-base">
                <UserCheck className="h-4 w-4 text-destructive" />
                Review license plate ownership
              </CardTitle>
              <CardDescription>
                {plateCollisions?.vehicleCount} active vehicle records share {plateCollisions?.count} normalized license {plateCollisions?.count === 1 ? "plate" : "plates"}.
                Choose the correct owner for each plate. No conflicting plate value will be rewritten until you confirm it here.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3 pt-0">
              {plateCollisions?.groups.map((collision) => (
                <div key={collision.normalizedPlate} className="rounded-md border border-destructive/30 bg-background/90">
                  <div className="border-b px-3 py-2">
                    <div className="font-mono font-semibold text-destructive">{collision.normalizedPlate}</div>
                    <div className="text-xs text-muted-foreground">
                      Select the resident who owns this plate. The other assignments will be removed.
                    </div>
                  </div>
                  <div className="divide-y">
                    {collision.vehicles.map((vehicle) => (
                      <div key={vehicle.vehicleId} className="flex flex-col gap-2 px-3 py-3 sm:flex-row sm:items-center sm:justify-between">
                        <div className="min-w-0">
                          <div className="font-medium">{vehicle.residentName}</div>
                          <div className="text-xs text-muted-foreground">
                            {vehicle.storedPlate}
                            {vehicle.address ? ` · ${vehicle.address}` : ""}
                            {vehicle.isMalformed ? " · formatting will be normalized" : ""}
                          </div>
                        </div>
                        <Button
                          size="sm"
                          variant="outline"
                          className="shrink-0"
                          disabled={resolvingPlateOwnerId !== null || isSyncing}
                          onClick={() => void confirmPlateOwner(
                            collision.normalizedPlate,
                            vehicle,
                            collision.vehicles.length - 1,
                          )}
                        >
                          <UserCheck className="mr-2 h-4 w-4" />
                          {resolvingPlateOwnerId === vehicle.vehicleId ? "Confirming…" : "Keep as owner"}
                        </Button>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
              <p className="text-xs text-muted-foreground">
                Confirming an owner removes only the other active duplicate vehicle records. Archived resident records are left untouched.
              </p>
            </CardContent>
          </Card>
        )}

        {!isPlateSpacingCleanupLoading && !isPlateSpacingCorrectionLoading &&
          ((plateSpacingCleanup?.count ?? 0) > 0 || (plateSpacingCorrection?.correctedVehicleCount ?? 0) > 0) && (
          <Card className="border-blue-400/70 bg-blue-50/50 dark:bg-blue-950/15">
            <CardHeader className="pb-3">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <div>
                  <CardTitle className="flex items-center gap-2 text-base">
                    <ScanLine className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                    LPR plate spacing
                  </CardTitle>
                  <CardDescription className="mt-1.5">
                    {`${plateSpacingCorrection?.totalVehicleCount ?? 0} total plate records in this correction batch: ${plateSpacingCorrection?.correctedVehicleCount ?? 0} corrected and ${plateSpacingCorrection?.pendingVehicleCount ?? 0} still needing formatting cleanup across ${plateSpacingCorrection?.affectedResidentCount ?? 0} residents.`}
                  </CardDescription>
                </div>
                <Button
                  size="sm"
                  onClick={() => {
                    const remainingCleanup = plateSpacingCleanup?.safeCount ?? (plateSpacingCleanup?.count ?? 0);
                    if (remainingCleanup > 0) void fixPlateSpaces();
                    else openPlateSpacingSyncPicker();
                  }}
                  disabled={
                    isFixingPlateSpaces ||
                    isSyncing ||
                    ((plateSpacingCleanup?.count ?? 0) > 0 &&
                      (plateSpacingCleanup?.safeCount ?? (plateSpacingCleanup?.count ?? 0)) === 0) ||
                    ((plateSpacingCleanup?.count ?? 0) === 0 &&
                      (plateSpacingCorrection?.residentIds.length ?? 0) === 0)
                  }
                  className="shrink-0"
                  data-testid="btn-fix-plate-spaces"
                >
                  <RefreshCw className={`mr-2 h-4 w-4 ${isFixingPlateSpaces ? "animate-spin" : ""}`} />
                  {isFixingPlateSpaces
                    ? "Starting…"
                    : (plateSpacingCleanup?.safeCount ?? (plateSpacingCleanup?.count ?? 0)) > 0
                      ? `Fix Plates & Re-sync ${plateSpacingCleanup?.safeCount ?? (plateSpacingCleanup?.count ?? 0)}`
                      : (
                        <>
                          Sync All
                          <ChevronDown className="ml-2 h-4 w-4" />
                        </>
                      )}
                </Button>
              </div>
            </CardHeader>
            <CardContent className="pt-0">
              {(plateSpacingCleanup?.collisionGroupCount ?? 0) > 0 ? (
                <div className="space-y-3">
                  <div className="rounded-md border border-destructive/30 bg-background/80 divide-y">
                    {plateSpacingCleanup?.collisions?.map((collision) => (
                      <div key={collision.compactPlate} className="px-3 py-2 text-sm">
                        <div className="font-mono font-semibold text-destructive">{collision.compactPlate}</div>
                        <div className="mt-1 text-xs text-muted-foreground">
                          {collision.vehicles.map((vehicle) =>
                            `${vehicle.residentName} (${vehicle.storedPlate}${vehicle.address ? ` · ${vehicle.address}` : ""})`,
                          ).join(" · ")}
                        </div>
                      </div>
                    ))}
                    <div className="px-3 py-2 text-xs font-medium text-destructive">
                      Formatting will be corrected without changing ownership. Use the ownership review above separately to choose the correct resident.
                    </div>
                  </div>
                  <AffectedPlateResidentsList
                    residents={plateSpacingCorrection?.affectedResidents ?? []}
                    sites={plateSpacingCorrection?.sites ?? []}
                    isSyncing={isSyncing}
                    syncingResidentId={syncingPlateResidentId}
                    syncingSiteSlug={syncingPlateSiteSlug}
                    onSync={(resident, siteSlug) => void syncAffectedPlateResident(resident.residentId, resident.residentName, siteSlug)}
                  />
                </div>
              ) : (plateSpacingCleanup?.count ?? 0) > 0 ? (
                <div className="space-y-3">
                  <div className="rounded-md border bg-background/80 divide-y">
                    {plateSpacingCleanup?.vehicles.map((vehicle) => (
                      <div key={vehicle.vehicleId} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                        <span className="min-w-0 truncate text-muted-foreground">{vehicle.residentName}</span>
                        <span className="shrink-0 font-mono">
                          <span className="text-destructive line-through">{vehicle.originalPlate}</span>
                          <span className="mx-2 text-muted-foreground">→</span>
                          <span className="font-semibold text-green-700 dark:text-green-400">{vehicle.correctedPlate}</span>
                        </span>
                      </div>
                    ))}
                  </div>
                  <AffectedPlateResidentsList
                    residents={plateSpacingCorrection?.affectedResidents ?? []}
                    sites={plateSpacingCorrection?.sites ?? []}
                    isSyncing={isSyncing}
                    syncingResidentId={syncingPlateResidentId}
                    syncingSiteSlug={syncingPlateSiteSlug}
                    onSync={(resident, siteSlug) => void syncAffectedPlateResident(resident.residentId, resident.residentName, siteSlug)}
                  />
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="rounded-md border bg-background/80 p-3 text-sm text-muted-foreground">
                    Spaces and hyphens have been removed. The list below now contains only residents still waiting or failed after correction. Send each resident to one site or all sites.
                    {plateSpacingCorrection?.sites.map((site) => (
                      <div key={site.siteSlug} className="mt-2 font-medium text-foreground">
                        {site.siteName}: {site.synced} synced · {site.error} errors · {site.pending + site.notSynced} waiting
                      </div>
                    ))}
                  </div>
                   <AffectedPlateResidentsList
                     residents={plateSpacingCorrection?.affectedResidents ?? []}
                     sites={plateSpacingCorrection?.sites ?? []}
                     isSyncing={isSyncing}
                     syncingResidentId={syncingPlateResidentId}
                     syncingSiteSlug={syncingPlateSiteSlug}
                     onSync={(resident, siteSlug) => void syncAffectedPlateResident(resident.residentId, resident.residentName, siteSlug)}
                   />
                </div>
              )}
              <p className="mt-3 text-xs text-muted-foreground">
                Spaces and hyphens are removed from plate values. Vehicle state and ownership are left unchanged.
              </p>
            </CardContent>
          </Card>
        )}

        {!isTexasPlateCleanupLoading && !isTexasPlateCorrectionLoading &&
          ((texasPlateCleanup?.count ?? 0) > 0 || (texasPlateCorrection?.correctedVehicleCount ?? 0) > 0) && (
          <Card className="border-amber-400/70 bg-amber-50/50 dark:bg-amber-950/15">
            <CardHeader className="pb-3">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <div>
                  <CardTitle className="flex items-center gap-2 text-base">
                    <WandSparkles className="h-4 w-4 text-amber-600 dark:text-amber-400" />
                    Texas plate correction
                  </CardTitle>
                  <CardDescription className="mt-1.5">
                    {(texasPlateCleanup?.count ?? 0) > 0
                      ? `${texasPlateCleanup?.count} vehicle records include TX as part of the plate number. UniFi needs the plate number without the state prefix for camera matching.`
                      : `${texasPlateCorrection?.correctedVehicleCount ?? 0} vehicle records were corrected across ${texasPlateCorrection?.affectedResidentCount ?? 0} residents.`}
                  </CardDescription>
                </div>
                {(texasPlateCleanup?.count ?? 0) > 0 ? (
                  <Button
                    size="sm"
                    onClick={() => void fixTexasPlatePrefixes()}
                    disabled={isFixingTexasPlates || isSyncing}
                    className="shrink-0"
                    data-testid="btn-fix-texas-plates"
                  >
                    <WandSparkles className={`mr-2 h-4 w-4 ${isFixingTexasPlates ? "animate-pulse" : ""}`} />
                    {isFixingTexasPlates ? "Correcting…" : `Correct & Re-sync ${texasPlateCleanup?.count}`}
                  </Button>
                ) : (
                  <div className="flex flex-wrap gap-2 shrink-0">
                    <Button
                      size="sm"
                      onClick={() => void retryBothGatesTexasPlates()}
                      disabled={isRetryingBothGates || isRetryingEastGate || isSyncing || (texasPlateCorrection?.residentIds.length ?? 0) === 0}
                      data-testid="btn-retry-both-gates-texas-plates"
                    >
                      <RefreshCw className={`mr-2 h-4 w-4 ${isRetryingBothGates ? "animate-spin" : ""}`} />
                      {isRetryingBothGates
                        ? bothGateSite
                          ? `Re-syncing ${bothGateSite.replace(/ NVR$/, "")}…`
                          : "Starting…"
                        : "Retry Both Gates"}
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => void retryEastGateTexasPlates()}
                      disabled={isRetryingEastGate || isRetryingBothGates || isSyncing || (texasPlateCorrection?.residentIds.length ?? 0) === 0}
                      data-testid="btn-retry-east-gate-texas-plates"
                    >
                      <RefreshCw className={`mr-2 h-4 w-4 ${isRetryingEastGate ? "animate-spin" : ""}`} />
                      {isRetryingEastGate ? "Starting…" : "Retry East Gate"}
                    </Button>
                  </div>
                )}
              </div>
            </CardHeader>
            <CardContent className="pt-0">
              {(texasPlateCleanup?.count ?? 0) > 0 ? (
                <div className="rounded-md border bg-background/80 divide-y">
                  {texasPlateCleanup?.vehicles.slice(0, 6).map((vehicle) => (
                    <div key={vehicle.vehicleId} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                      <span className="min-w-0 truncate text-muted-foreground">{vehicle.residentName}</span>
                      <span className="shrink-0 font-mono">
                        <span className="text-destructive line-through">{vehicle.originalPlate}</span>
                        <span className="mx-2 text-muted-foreground">→</span>
                        <span className="font-semibold text-green-700 dark:text-green-400">{vehicle.correctedPlate}</span>
                      </span>
                    </div>
                  ))}
                  {(texasPlateCleanup?.count ?? 0) > 6 && (
                    <div className="px-3 py-2 text-xs text-muted-foreground">
                      Plus {(texasPlateCleanup?.count ?? 0) - 6} more affected vehicle records.
                    </div>
                  )}
                </div>
              ) : (
                 <div className="space-y-3">
                   <div className="rounded-md border bg-background/80 p-3 text-sm text-muted-foreground">
                     The correction record stays here permanently. The list below contains only the {texasPlateCorrection?.pendingResidentCount ?? 0} residents still waiting or failed on East Gate or West Gate.
                     {texasPlateCorrection?.sites
                       .filter((site) => site.siteSlug === "east-gate-nvr" || site.siteSlug === "west-gate-nvr")
                       .map((site) => (
                         <div key={site.siteSlug} className="mt-2 font-medium text-foreground">
                           {site.siteName.replace(/ NVR$/, "")}: {site.synced} synced · {site.error} errors · {site.pending + site.notSynced} waiting
                         </div>
                       ))}
                   </div>
                   <AffectedPlateResidentsList
                     residents={texasPlateCorrection?.affectedResidents ?? []}
                     sites={texasPlateCorrection?.sites ?? []}
                     isSyncing={isSyncing}
                     syncingResidentId={syncingPlateResidentId}
                     syncingSiteSlug={syncingPlateSiteSlug}
                     onSync={(resident, siteSlug) => void syncAffectedPlateResident(resident.residentId, resident.residentName, siteSlug)}
                   />
                 </div>
              )}
              <p className="mt-3 text-xs text-muted-foreground">
                Only TX followed by a space or hyphen is changed. Real plates that begin with TX remain untouched.
              </p>
            </CardContent>
          </Card>
        )}

        <Card className="border-red-300/70 dark:border-red-800/70">
          <CardHeader className="pb-3">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
              <div>
                <CardTitle className="flex items-center gap-2 text-base">
                  <AlertCircle className="h-4 w-4 text-destructive" />
                  Plate-correction sync failures
                </CardTitle>
                <CardDescription className="mt-1.5">
                  Permanent record of residents that failed during the completed plate-correction sync.
                </CardDescription>
              </div>
              {failedPlateSyncRun && (
                <Badge variant="outline" className="w-fit shrink-0 border-red-300 bg-red-50 font-mono text-red-800 dark:border-red-800 dark:bg-red-950/30 dark:text-red-300">
                  {failedPlateSyncRun.runId}
                </Badge>
              )}
            </div>
          </CardHeader>
          <CardContent>
            {isFailedPlateSyncRunLoading ? (
              <div className="space-y-2">
                <Skeleton className="h-5 w-52" />
                <Skeleton className="h-28 w-full" />
              </div>
            ) : failedPlateSyncRun ? (
              <div className="space-y-3">
                <div className="flex flex-wrap gap-x-5 gap-y-1 text-sm text-muted-foreground">
                  <span><strong className="text-foreground">{failedPlateSyncRun.failedResidentCount}</strong> residents</span>
                  <span><strong className="text-foreground">{failedPlateSyncRun.failedAttemptCount}</strong> failed attempts</span>
                  <span>{new Date(failedPlateSyncRun.startedAt).toLocaleString()} – {new Date(failedPlateSyncRun.finishedAt).toLocaleString()}</span>
                </div>
                <div className="max-h-96 divide-y overflow-y-auto rounded-md border">
                  {failedPlateSyncRun.failedResidents.map((resident) => (
                    <div key={resident.residentId} className="flex items-start justify-between gap-3 px-3 py-2 text-sm">
                      <div className="min-w-0">
                        <div className="font-medium">{resident.residentName}</div>
                        <div className="text-xs text-muted-foreground">
                          Resident #{resident.residentId}
                          {resident.attemptCount > 1 ? ` · ${resident.attemptCount} failed attempts` : ""}
                        </div>
                      </div>
                      <Badge
                        variant="destructive"
                        className="shrink-0"
                        title={resident.errors.join("\n")}
                      >
                        Failed
                      </Badge>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">The sync-run record is unavailable.</p>
            )}
          </CardContent>
        </Card>

        {/* Actual per-console push progress, from the existing sync job */}
        <div>
          <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide mb-2">
            Console Sync Progress
          </h2>
          <p className="mb-4 text-xs text-muted-foreground">Progress of the actual sync, updated every 3 seconds. Successful, failed, and unprocessed residents are counted separately for each console. No separate scan is needed.</p>
          {isSitesLoading || isStatusLoading ? (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {[1, 2, 3].map((i) => (
                <Card key={i}>
                  <CardHeader className="pb-3">
                    <Skeleton className="h-4 w-32" />
                    <Skeleton className="h-3 w-24 mt-1" />
                  </CardHeader>
                  <CardContent className="space-y-3">
                    <Skeleton className="h-12 w-full" />
                    <Skeleton className="h-4 w-full" />
                  </CardContent>
                </Card>
              ))}
            </div>
          ) : status?.sites && status.sites.length > 0 ? (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {status.sites.map((site) => (
                <SiteHealthCard key={site.siteId} site={site} job={jobProgress} progressUnavailable={progressUnavailable} syncBusy={isSyncing || isStarting} />
              ))}
            </div>
          ) : (
            <Card className="border-dashed">
              <CardContent className="flex flex-col items-center justify-center py-10 text-center">
                <Server className="w-10 h-10 text-muted-foreground mb-3" />
                <p className="font-medium">No active sites configured</p>
                <p className="text-sm text-muted-foreground mt-1">
                  Add UniFi controller sites in Settings to enable multi-site sync.
                </p>
              </CardContent>
            </Card>
          )}
        </div>

        {/* Overall Sync Health + Activity Log */}
        <div className="grid gap-6 md:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle>Saved Resident Sync Status</CardTitle>
              <CardDescription>Recorded resident status across all sites — separate from the current sync job</CardDescription>
            </CardHeader>
            <CardContent>
              {isStatusLoading ? (
                <div className="space-y-4">
                  <Skeleton className="h-4 w-full" />
                  <Skeleton className="h-20 w-full" />
                  <Skeleton className="h-4 w-1/2" />
                </div>
              ) : (
                <div className="space-y-6">
                  <div className="space-y-2">
                    <div className="flex justify-between text-sm">
                      <span className="font-medium text-muted-foreground">Recorded successful syncs</span>
                      <span className="font-medium">{progressPercent.toFixed(1)}% Synced</span>
                    </div>
                    <Progress value={progressPercent} className="h-2.5" />
                  </div>

                  <div className="grid grid-cols-2 gap-4 pt-2">
                    <div className="bg-card border rounded-lg p-4 flex flex-col items-center justify-center text-center">
                      <span className="text-3xl font-bold text-green-600 dark:text-green-500">
                        {status?.synced ?? 0}
                      </span>
                      <span className="text-sm font-medium text-muted-foreground mt-1">
                        Successfully Synced
                      </span>
                    </div>
                    <div className="bg-card border rounded-lg p-4 flex flex-col items-center justify-center text-center">
                      <span className="text-3xl font-bold text-destructive">
                        {status?.error ?? 0}
                      </span>
                      <span className="text-sm font-medium text-muted-foreground mt-1">
                        Sync Errors
                      </span>
                    </div>
                    <div className="bg-card border rounded-lg p-4 flex flex-col items-center justify-center text-center">
                      <span className="text-3xl font-bold text-yellow-600 dark:text-yellow-500">
                        {status?.pending ?? 0}
                      </span>
                      <span className="text-sm font-medium text-muted-foreground mt-1">
                        Pending Sync
                      </span>
                    </div>
                    <div className="bg-card border rounded-lg p-4 flex flex-col items-center justify-center text-center">
                      <span className="text-3xl font-bold text-muted-foreground">
                        {status?.notSynced ?? 0}
                      </span>
                      <span className="text-sm font-medium text-muted-foreground mt-1">
                        Not Synced
                      </span>
                    </div>
                  </div>

                  {status?.lastSyncAt && (
                    <div className="text-sm text-center text-muted-foreground">
                      Last sync: {new Date(status.lastSyncAt).toLocaleString()}
                    </div>
                  )}
                </div>
              )}
            </CardContent>
          </Card>

          <Card className="flex flex-col h-[500px]">
            <CardHeader>
              <CardTitle>Sync Log</CardTitle>
              <CardDescription>Recent synchronisation events</CardDescription>
            </CardHeader>
            <CardContent className="flex-1 overflow-auto pr-4">
              {isActivityLoading ? (
                <div className="space-y-4">
                  {Array.from({ length: 5 }).map((_, i) => (
                    <div key={i} className="flex gap-3">
                      <Skeleton className="h-8 w-8 rounded-full" />
                      <div className="flex-1 space-y-2">
                        <Skeleton className="h-4 w-3/4" />
                        <Skeleton className="h-3 w-1/2" />
                      </div>
                    </div>
                  ))}
                </div>
              ) : !activity || activity.filter((a) => a.action === "synced" || a.action === "sync_failed").length === 0 ? (
                <div className="h-full flex items-center justify-center text-muted-foreground text-sm">
                  No recent sync activity
                </div>
              ) : (
                <div className="space-y-4 relative before:absolute before:inset-0 before:ml-5 before:-translate-x-px md:before:mx-auto md:before:translate-x-0 before:h-full before:w-0.5 before:bg-gradient-to-b before:from-transparent before:via-slate-300 before:to-transparent">
                  {activity
                    .filter((a) => a.action === "synced" || a.action === "sync_failed")
                    .map((log) => (
                      <div
                        key={log.id}
                        className="relative flex items-center justify-between md:justify-normal md:odd:flex-row-reverse group is-active"
                        data-testid={`sync-log-${log.id}`}
                      >
                        <div className="flex items-center justify-center w-10 h-10 rounded-full border border-white bg-slate-300 group-[.is-active]:bg-emerald-500 text-slate-500 group-[.is-active]:text-emerald-50 shadow shrink-0 md:order-1 md:group-odd:-translate-x-1/2 md:group-even:translate-x-1/2">
                          {log.status === "success" ? (
                            <CheckCircle2 className="w-5 h-5 text-white" />
                          ) : (
                            <AlertCircle className="w-5 h-5 text-destructive" />
                          )}
                        </div>
                        <div className="w-[calc(100%-4rem)] md:w-[calc(50%-2.5rem)] bg-card p-4 rounded border shadow-sm">
                          <div className="flex items-center justify-between space-x-2 mb-1">
                            <div className="font-bold text-slate-900 dark:text-slate-100">
                              {log.entityName}
                            </div>
                            <time className="text-xs font-medium text-muted-foreground">
                              {new Date(log.createdAt).toLocaleTimeString()}
                            </time>
                          </div>
                          <div className="text-sm text-slate-500 dark:text-slate-400">
                            {log.message ||
                              (log.status === "success" ? "Synced successfully" : "Sync failed")}
                          </div>
                        </div>
                      </div>
                    ))}
                </div>
              )}
            </CardContent>
          </Card>
        </div>

        {/* Event Pull Pipeline */}
        <EventPullStatusPanel />

        {/* Cloudflare Tunnel Setup Guide */}
        <CloudflareTunnelGuide />
      </div>

      <Dialog open={showPlateSpacingSyncPicker} onOpenChange={setShowPlateSpacingSyncPicker}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Choose LPR sync destinations</DialogTitle>
            <DialogDescription>
              Select where to send the {plateSpacingCorrection?.residentIds.length ?? 0} residents still waiting or failed after plate correction.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-2 py-1">
            <label className="flex cursor-pointer items-center gap-3 rounded-lg border p-3 transition-colors hover:bg-muted/50">
              <Checkbox
                checked={plateSpacingSyncAllSites}
                onCheckedChange={(checked) => {
                  setPlateSpacingSyncAllSites(!!checked);
                  if (checked) setSelectedPlateSpacingSiteSlugs(new Set());
                }}
              />
              <div className="flex-1 min-w-0">
                <div className="text-sm font-semibold">All Sites</div>
                <div className="text-xs text-muted-foreground">Push every remaining resident to every active UniFi site</div>
              </div>
            </label>

            {!plateSpacingSyncAllSites && (
              <div className="space-y-1.5 pt-1">
                {(plateSpacingCorrection?.sites ?? []).map((site) => {
                  const checked = selectedPlateSpacingSiteSlugs.has(site.siteSlug);
                  return (
                    <label
                      key={site.siteSlug}
                      className="flex cursor-pointer items-center gap-3 rounded-lg border p-3 transition-colors hover:bg-muted/50"
                    >
                      <Checkbox
                        checked={checked}
                        onCheckedChange={(value) => {
                          setSelectedPlateSpacingSiteSlugs((previous) => {
                            const next = new Set(previous);
                            if (value) next.add(site.siteSlug);
                            else next.delete(site.siteSlug);
                            return next;
                          });
                        }}
                      />
                      <Server className="h-4 w-4 shrink-0 text-muted-foreground" />
                      <div className="flex-1 min-w-0">
                        <div className="text-sm font-medium">{site.siteName}</div>
                        <div className="text-xs text-muted-foreground">
                          {site.synced} synced · {site.error} errors · {site.pending + site.notSynced} waiting
                        </div>
                      </div>
                    </label>
                  );
                })}
              </div>
            )}
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setShowPlateSpacingSyncPicker(false)}>
              Cancel
            </Button>
            <Button
              onClick={confirmPlateSpacingSync}
              disabled={
                (!plateSpacingSyncAllSites && selectedPlateSpacingSiteSlugs.size === 0) ||
                (plateSpacingCorrection?.residentIds.length ?? 0) === 0
              }
            >
              <RefreshCw className="mr-2 h-4 w-4" />
              Start Sync
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Layout>
  );
}
