import { useState, useEffect, useCallback } from "react";
import { 
  useGetSyncStatus, getGetSyncStatusQueryKey,
  useSyncAllResidents,
  useGetRecentActivity,
  useTriggerLdapRefresh,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { Layout } from "@/components/layout";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { Skeleton } from "@/components/ui/skeleton";
import { RefreshCw, ServerCrash, CheckCircle2, AlertCircle, Users, Terminal } from "lucide-react";
import { Progress } from "@/components/ui/progress";

export default function SyncCenter() {
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const { data: status, isLoading: isStatusLoading } = useGetSyncStatus();
  const { data: activity, isLoading: isActivityLoading } = useGetRecentActivity({ limit: 20 });
  const syncAllMutation = useSyncAllResidents();
  const ldapRefreshMutation = useTriggerLdapRefresh();
  const [ldapResult, setLdapResult] = useState<{ ok: boolean; message: string; residentCount?: number } | null>(null);
  const [ldapLogs, setLdapLogs] = useState<{ lines: string[]; total: number } | null>(null);
  const [ldapStatus, setLdapStatus] = useState<{ ok: boolean; cachedResidents?: number; cacheAgeMs?: number | null; message?: string } | null>(null);
  const [isLoadingLogs, setIsLoadingLogs] = useState(false);

  const fetchLdapDiagnostics = useCallback(async () => {
    setIsLoadingLogs(true);
    try {
      const [statusResp, logsResp] = await Promise.all([
        fetch("/api/sync/ldap-status"),
        fetch("/api/sync/ldap-logs?n=80"),
      ]);
      const statusData = await statusResp.json();
      const logsData = await logsResp.json();
      setLdapStatus(statusResp.ok ? { ok: true, ...statusData } : { ok: false, message: statusData.message });
      setLdapLogs(logsResp.ok && logsData.lines ? logsData : null);
    } catch {
      setLdapStatus({ ok: false, message: "LDAP server unreachable" });
    } finally {
      setIsLoadingLogs(false);
    }
  }, []);

  useEffect(() => {
    fetchLdapDiagnostics();
    const interval = setInterval(fetchLdapDiagnostics, 15000);
    return () => clearInterval(interval);
  }, [fetchLdapDiagnostics]);

  const handleBulkSync = async () => {
    try {
      await syncAllMutation.mutateAsync();
      queryClient.invalidateQueries({ queryKey: getGetSyncStatusQueryKey() });
      toast({ title: "Bulk sync initiated" });
    } catch (e) {
      toast({ title: "Failed to start bulk sync", variant: "destructive" });
    }
  };

  const handleLdapRefresh = async () => {
    setLdapResult(null);
    try {
      const result = await ldapRefreshMutation.mutateAsync();
      setLdapResult(result as { ok: boolean; message: string; residentCount?: number });
      toast({ title: "Site Manager LDAP refreshed", description: `${result.residentCount ?? 0} residents ready for UniFi sync` });
    } catch (e) {
      setLdapResult({ ok: false, message: "Could not reach LDAP server — is the bridge running?" });
      toast({ title: "LDAP refresh failed", variant: "destructive" });
    }
  };

  const total = (status?.synced || 0) + (status?.pending || 0) + (status?.error || 0) + (status?.notSynced || 0);
  const progressPercent = total > 0 ? ((status?.synced || 0) / total) * 100 : 0;

  return (
    <Layout>
      <div className="space-y-6 max-w-5xl mx-auto">
        <div className="flex flex-col sm:flex-row justify-between gap-4 items-start sm:items-center">
          <h1 className="text-3xl font-bold tracking-tight">Sync Center</h1>
          <div className="flex items-center gap-4">
            {isStatusLoading ? (
              <Skeleton className="h-6 w-32" />
            ) : status?.unifiConnected ? (
              <span className="inline-flex items-center px-3 py-1 rounded-full text-sm font-medium bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-300 border border-green-200 dark:border-green-800/50" data-testid="status-unifi-connected">
                <CheckCircle2 className="w-4 h-4 mr-2" /> UniFi Connected
              </span>
            ) : (
              <span className="inline-flex items-center px-3 py-1 rounded-full text-sm font-medium bg-destructive/10 text-destructive border border-destructive/20" data-testid="status-unifi-disconnected">
                <ServerCrash className="w-4 h-4 mr-2" /> UniFi Disconnected
              </span>
            )}
            <Button 
              onClick={handleBulkSync} 
              disabled={syncAllMutation.isPending || !status?.unifiConnected}
              className="min-w-[140px]"
              data-testid="btn-bulk-sync"
            >
              <RefreshCw className={`w-4 h-4 mr-2 ${syncAllMutation.isPending ? 'animate-spin' : ''}`} />
              {syncAllMutation.isPending ? "Syncing..." : "Sync All Data"}
            </Button>
          </div>
        </div>

        {/* Site Manager LDAP sync card */}
        <Card className="border-blue-200 dark:border-blue-800/50 bg-blue-50/50 dark:bg-blue-950/20">
          <CardHeader className="pb-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Users className="w-5 h-5 text-blue-600 dark:text-blue-400" />
                <CardTitle className="text-base">Site Manager People Sync</CardTitle>
              </div>
              <Button
                size="sm"
                variant="outline"
                onClick={handleLdapRefresh}
                disabled={ldapRefreshMutation.isPending}
                className="border-blue-300 text-blue-700 hover:bg-blue-100 dark:border-blue-700 dark:text-blue-300 dark:hover:bg-blue-900/30"
                data-testid="btn-ldap-refresh"
              >
                <RefreshCw className={`w-3.5 h-3.5 mr-1.5 ${ldapRefreshMutation.isPending ? "animate-spin" : ""}`} />
                {ldapRefreshMutation.isPending ? "Refreshing…" : "Force Refresh"}
              </Button>
            </div>
            <CardDescription>
              Push residents to UniFi Site Manager via LDAP directory sync
            </CardDescription>
          </CardHeader>
          <CardContent>
            {ldapResult ? (
              <div className={`flex items-start gap-2 text-sm p-3 rounded-md ${ldapResult.ok ? "bg-green-50 text-green-800 dark:bg-green-900/20 dark:text-green-300" : "bg-destructive/10 text-destructive"}`}>
                {ldapResult.ok ? <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0" /> : <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />}
                <span>
                  {ldapResult.ok
                    ? `${ldapResult.residentCount ?? 0} residents refreshed — UniFi will sync on its next poll`
                    : ldapResult.message}
                </span>
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">
                Click <strong>Force Refresh</strong> to clear the LDAP cache so UniFi Site Manager picks up the latest resident list immediately on its next scheduled sync.
              </p>
            )}
          </CardContent>
        </Card>

        {/* LDAP Diagnostics card */}
        <Card className="border-slate-200 dark:border-slate-700">
          <CardHeader className="pb-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Terminal className="w-5 h-5 text-slate-600 dark:text-slate-400" />
                <CardTitle className="text-base">LDAP Server Diagnostics</CardTitle>
              </div>
              <div className="flex items-center gap-2">
                {ldapStatus && (
                  <span className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-xs font-medium ${ldapStatus.ok ? "bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400" : "bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400"}`}>
                    <span className={`w-1.5 h-1.5 rounded-full ${ldapStatus.ok ? "bg-green-500" : "bg-red-500"}`} />
                    {ldapStatus.ok ? `Online · ${ldapStatus.cachedResidents ?? 0} residents cached` : "Offline"}
                  </span>
                )}
                <Button size="sm" variant="ghost" onClick={fetchLdapDiagnostics} disabled={isLoadingLogs} className="h-7 px-2">
                  <RefreshCw className={`w-3.5 h-3.5 ${isLoadingLogs ? "animate-spin" : ""}`} />
                </Button>
              </div>
            </div>
            <CardDescription>
              Live log from the LDAP directory server — shows exactly what UniFi sends when it queries for people
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="bg-slate-950 dark:bg-black rounded-md p-3 h-56 overflow-auto font-mono text-xs text-slate-300 space-y-0.5">
              {!ldapLogs && !ldapStatus && (
                <p className="text-slate-500 italic">Loading…</p>
              )}
              {ldapStatus && !ldapStatus.ok && (
                <p className="text-red-400">⚠ {ldapStatus.message ?? "LDAP server not reachable — is it running on the PC?"}</p>
              )}
              {ldapLogs?.lines.length === 0 && ldapStatus?.ok && (
                <p className="text-slate-500 italic">No log entries yet — trigger a sync in Site Manager to see activity here</p>
              )}
              {ldapLogs?.lines.map((line, i) => {
                const isSearch = line.includes("SEARCH");
                const isBind = line.includes("BIND");
                const isError = line.includes("error") || line.includes("FAIL") || line.includes("threw");
                const isSent = line.includes("sent ");
                return (
                  <div key={i} className={`leading-relaxed ${isError ? "text-red-400" : isSent ? "text-green-400" : isSearch ? "text-yellow-300" : isBind ? "text-blue-400" : "text-slate-400"}`}>
                    {line}
                  </div>
                );
              })}
            </div>
            {ldapLogs && ldapLogs.total > 80 && (
              <p className="text-xs text-muted-foreground mt-1.5">Showing last 80 of {ldapLogs.total} entries</p>
            )}
          </CardContent>
        </Card>

        <div className="grid gap-6 md:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle>Sync Health Overview</CardTitle>
              <CardDescription>Current synchronization state with UniFi Access</CardDescription>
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
                      <span className="font-medium text-muted-foreground">Overall Progress</span>
                      <span className="font-medium">{progressPercent.toFixed(1)}% Synced</span>
                    </div>
                    <Progress value={progressPercent} className="h-2.5" />
                  </div>
                  
                  <div className="grid grid-cols-2 gap-4 pt-2">
                    <div className="bg-card border rounded-lg p-4 flex flex-col items-center justify-center text-center">
                      <span className="text-3xl font-bold text-green-600 dark:text-green-500">{status?.synced || 0}</span>
                      <span className="text-sm font-medium text-muted-foreground mt-1">Successfully Synced</span>
                    </div>
                    <div className="bg-card border rounded-lg p-4 flex flex-col items-center justify-center text-center">
                      <span className="text-3xl font-bold text-destructive">{status?.error || 0}</span>
                      <span className="text-sm font-medium text-muted-foreground mt-1">Sync Errors</span>
                    </div>
                    <div className="bg-card border rounded-lg p-4 flex flex-col items-center justify-center text-center">
                      <span className="text-3xl font-bold text-yellow-600 dark:text-yellow-500">{status?.pending || 0}</span>
                      <span className="text-sm font-medium text-muted-foreground mt-1">Pending Sync</span>
                    </div>
                    <div className="bg-card border rounded-lg p-4 flex flex-col items-center justify-center text-center">
                      <span className="text-3xl font-bold text-muted-foreground">{status?.notSynced || 0}</span>
                      <span className="text-sm font-medium text-muted-foreground mt-1">Not Synced</span>
                    </div>
                  </div>
                  
                  {status?.lastSyncAt && (
                    <div className="text-sm text-center text-muted-foreground mt-4">
                      Last successful bulk sync: {new Date(status.lastSyncAt).toLocaleString()}
                    </div>
                  )}
                </div>
              )}
            </CardContent>
          </Card>

          <Card className="flex flex-col h-[500px]">
            <CardHeader>
              <CardTitle>Sync Log</CardTitle>
              <CardDescription>Recent synchronization events and errors</CardDescription>
            </CardHeader>
            <CardContent className="flex-1 overflow-auto pr-4">
              {isActivityLoading ? (
                <div className="space-y-4">
                  {Array.from({ length: 5 }).map((_, i) => (
                    <div key={i} className="flex gap-3"><Skeleton className="h-8 w-8 rounded-full" /><div className="flex-1 space-y-2"><Skeleton className="h-4 w-3/4" /><Skeleton className="h-3 w-1/2" /></div></div>
                  ))}
                </div>
              ) : activity?.length === 0 ? (
                <div className="h-full flex items-center justify-center text-muted-foreground text-sm">
                  No recent sync activity
                </div>
              ) : (
                <div className="space-y-4 relative before:absolute before:inset-0 before:ml-5 before:-translate-x-px md:before:mx-auto md:before:translate-x-0 before:h-full before:w-0.5 before:bg-gradient-to-b before:from-transparent before:via-slate-300 before:to-transparent">
                  {activity?.filter(a => a.action === 'synced' || a.action === 'sync_failed').map((log, index) => (
                    <div key={log.id} className="relative flex items-center justify-between md:justify-normal md:odd:flex-row-reverse group is-active" data-testid={`sync-log-${log.id}`}>
                      <div className="flex items-center justify-center w-10 h-10 rounded-full border border-white bg-slate-300 group-[.is-active]:bg-emerald-500 text-slate-500 group-[.is-active]:text-emerald-50 shadow shrink-0 md:order-1 md:group-odd:-translate-x-1/2 md:group-even:translate-x-1/2">
                        {log.status === 'success' ? (
                          <CheckCircle2 className="w-5 h-5 text-white" />
                        ) : (
                          <AlertCircle className="w-5 h-5 text-destructive" />
                        )}
                      </div>
                      <div className="w-[calc(100%-4rem)] md:w-[calc(50%-2.5rem)] bg-card p-4 rounded border shadow-sm">
                        <div className="flex items-center justify-between space-x-2 mb-1">
                          <div className="font-bold text-slate-900 dark:text-slate-100">{log.entityName}</div>
                          <time className="text-xs font-medium text-muted-foreground">{new Date(log.createdAt).toLocaleTimeString()}</time>
                        </div>
                        <div className="text-sm text-slate-500 dark:text-slate-400">
                          {log.message || (log.status === 'success' ? 'Synced successfully' : 'Sync failed')}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </Layout>
  );
}
