import { useState } from "react";
import { 
  useGetSyncStatus, getGetSyncStatusQueryKey,
  useSyncAllResidents,
  useGetRecentActivity
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { Layout } from "@/components/layout";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { Skeleton } from "@/components/ui/skeleton";
import { RefreshCw, ServerCrash, CheckCircle2, AlertCircle, Clock } from "lucide-react";
import { Progress } from "@/components/ui/progress";

export default function SyncCenter() {
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const { data: status, isLoading: isStatusLoading } = useGetSyncStatus();
  const { data: activity, isLoading: isActivityLoading } = useGetRecentActivity({ limit: 20 });
  const syncAllMutation = useSyncAllResidents();

  const handleBulkSync = async () => {
    try {
      await syncAllMutation.mutateAsync({});
      queryClient.invalidateQueries({ queryKey: getGetSyncStatusQueryKey() });
      toast({ title: "Bulk sync initiated" });
    } catch (e) {
      toast({ title: "Failed to start bulk sync", variant: "destructive" });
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
