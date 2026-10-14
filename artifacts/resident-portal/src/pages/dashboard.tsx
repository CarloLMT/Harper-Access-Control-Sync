import { useState } from "react";
import { Link } from "wouter";
import { getGetRecentActivityQueryKey, getGetDashboardStatsQueryKey, useGetDashboardStats, useGetRecentActivity, useHealthCheck } from "@workspace/api-client-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Users, Car, Key, AlertCircle, CheckCircle2, ServerCrash, Clock, Shield, Waves, Copy, Check, ClipboardList, ArrowRight } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { Layout } from "@/components/layout";
import { useAuth } from "@/contexts/auth-context";

function CopyLinkButton({ path, label, icon: Icon, color }: {
  path: string; label: string; icon: React.ElementType; color: string;
}) {
  const [copied, setCopied] = useState(false);
  const base = import.meta.env.BASE_URL.replace(/\/$/, "");
  const url = `${window.location.origin}${base}${path}`;

  function handleCopy() {
    void navigator.clipboard.writeText(url).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  }

  return (
    <div className="flex items-center gap-3 rounded-lg border bg-muted/30 px-4 py-3">
      <div className={`flex-shrink-0 rounded-md p-2 ${color}`}>
        <Icon className="h-4 w-4 text-white" />
      </div>
      <div className="flex-1 min-w-0">
        <p className="text-sm font-medium">{label}</p>
        <p className="text-xs text-muted-foreground font-mono truncate">{url}</p>
      </div>
      <Button size="sm" variant="outline" onClick={handleCopy} className="flex-shrink-0 gap-1.5">
        {copied ? <Check className="h-3.5 w-3.5 text-green-600" /> : <Copy className="h-3.5 w-3.5" />}
        {copied ? "Copied!" : "Copy"}
      </Button>
    </div>
  );
}

export default function Dashboard() {
  const { user } = useAuth();
  const showRecentActivity = user?.isAdmin === true;
  const { data: stats, isLoading: statsLoading } = useGetDashboardStats({
    query: { queryKey: getGetDashboardStatsQueryKey(), refetchInterval: 15_000, refetchOnMount: "always" },
  });
  const { data: activity, isLoading: activityLoading } = useGetRecentActivity(
    { limit: 5 },
    { query: { enabled: showRecentActivity, queryKey: getGetRecentActivityQueryKey({ limit: 5 }) } },
  );
  const { data: health, isLoading: healthLoading } = useHealthCheck();

  const isHealthy = health?.status === "ok";

  return (
    <Layout>
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <h1 className="text-3xl font-bold tracking-tight">Dashboard</h1>
          <div className="flex items-center gap-2" data-testid="status-health">
            {healthLoading ? (
              <Skeleton className="h-6 w-24" />
            ) : isHealthy ? (
              <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200">
                <CheckCircle2 className="w-4 h-4 mr-1.5" /> System Healthy
              </span>
            ) : (
              <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-destructive/10 text-destructive dark:bg-destructive/20">
                <ServerCrash className="w-4 h-4 mr-1.5" /> System Degraded
              </span>
            )}
          </div>
        </div>

        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
              <CardTitle className="text-sm font-medium">Active resident profiles</CardTitle>
              <Users className="h-4 w-4 text-muted-foreground" />
            </CardHeader>
            <CardContent>
              {statsLoading ? (
                <Skeleton className="h-8 w-20" />
              ) : (
                <div className="text-2xl font-bold" data-testid="stat-total-residents">{stats?.totalResidents || 0}</div>
              )}
              <p className="text-xs text-muted-foreground mt-1">
                {stats?.activeResidents || 0} synced · not verified unique people
              </p>
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
              <CardTitle className="text-sm font-medium">Vehicles</CardTitle>
              <Car className="h-4 w-4 text-muted-foreground" />
            </CardHeader>
            <CardContent>
              {statsLoading ? (
                <Skeleton className="h-8 w-20" />
              ) : (
                <div className="text-2xl font-bold" data-testid="stat-total-vehicles">{stats?.totalVehicles || 0}</div>
              )}
              <p className="text-xs text-muted-foreground mt-1">Registered on site</p>
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
              <CardTitle className="text-sm font-medium">Credentials</CardTitle>
              <Key className="h-4 w-4 text-muted-foreground" />
            </CardHeader>
            <CardContent>
              {statsLoading ? (
                <Skeleton className="h-8 w-20" />
              ) : (
                <div className="text-2xl font-bold" data-testid="stat-total-credentials">{stats?.totalCredentials || 0}</div>
              )}
              <p className="text-xs text-muted-foreground mt-1">PINs, NFCs, Apps</p>
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
              <CardTitle className="text-sm font-medium">Sync Errors</CardTitle>
              <AlertCircle className="h-4 w-4 text-destructive" />
            </CardHeader>
            <CardContent>
              {statsLoading ? (
                <Skeleton className="h-8 w-20" />
              ) : (
                <div className="text-2xl font-bold text-destructive" data-testid="stat-error-count">{stats?.errorCount || 0}</div>
              )}
              <p className="text-xs text-muted-foreground mt-1">
                {stats?.pendingSyncCount || 0} pending sync
              </p>
            </CardContent>
          </Card>
        </div>

        {/* Pending self-registrations alert */}
        {!statsLoading && (stats?.pendingRegistrations ?? 0) > 0 && (
          <div className="flex items-center gap-4 rounded-lg border border-amber-300 bg-amber-50 px-5 py-4">
            <div className="flex-shrink-0 rounded-full bg-amber-100 p-2.5">
              <ClipboardList className="h-5 w-5 text-amber-700" />
            </div>
            <div className="flex-1 min-w-0">
              <p className="font-semibold text-amber-900">
                {stats!.pendingRegistrations} pending registration{stats!.pendingRegistrations !== 1 ? "s" : ""} need review
              </p>
              <p className="text-sm text-amber-700 mt-0.5">
                {stats!.pendingRegistrations === 1
                  ? "A resident filled out the access registration form and is waiting for your approval."
                  : `${stats!.pendingRegistrations} residents filled out the access registration form and are waiting for your approval.`}
              </p>
            </div>
            <Link href="/pending-registrations" className="flex-shrink-0">
              <Button variant="outline" className="border-amber-400 text-amber-800 hover:bg-amber-100 gap-1.5">
                Review <ArrowRight className="h-3.5 w-3.5" />
              </Button>
            </Link>
          </div>
        )}

        {/* Registration Links */}
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">Resident Registration Links</CardTitle>
            <CardDescription>Share these links with residents so they can register on their own.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <CopyLinkButton path="/access-registration" label="Access Registration" icon={Shield} color="bg-slate-600" />
            <CopyLinkButton path="/pool-registration" label="Pool Registration" icon={Waves} color="bg-blue-600" />
          </CardContent>
        </Card>

        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-7">
          <Card className={showRecentActivity ? "md:col-span-2 lg:col-span-4" : "md:col-span-2 lg:col-span-7"}>
            <CardHeader>
              <CardTitle>Role Distribution</CardTitle>
              <CardDescription>Non-archived profiles by role (not unique people)</CardDescription>
            </CardHeader>
            <CardContent>
              {statsLoading ? (
                <div className="space-y-4">
                  <Skeleton className="h-8 w-full" />
                  <Skeleton className="h-8 w-full" />
                  <Skeleton className="h-8 w-full" />
                </div>
              ) : (
                <div className="space-y-4">
                  {Object.entries(stats?.byRole || {}).map(([role, count]) => (
                    <div key={role} className="flex items-center justify-between" data-testid={`stat-role-${role}`}>
                      <div className="flex items-center">
                        <div className="w-2 h-2 rounded-full bg-primary mr-2" />
                        <span className="capitalize">{role}</span>
                      </div>
                      <span className="font-bold">{count}</span>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>

          {showRecentActivity && <Card className="md:col-span-2 lg:col-span-3">
            <CardHeader>
              <CardTitle>Recent Activity</CardTitle>
              <CardDescription>Latest system events</CardDescription>
            </CardHeader>
            <CardContent>
              {activityLoading ? (
                <div className="space-y-4">
                  <Skeleton className="h-10 w-full" />
                  <Skeleton className="h-10 w-full" />
                  <Skeleton className="h-10 w-full" />
                </div>
              ) : activity?.length === 0 ? (
                <div className="text-center py-6 text-muted-foreground">
                  No recent activity
                </div>
              ) : (
                <div className="space-y-4">
                  {activity?.map((log) => (
                    <div key={log.id} className="flex items-start gap-3" data-testid={`activity-log-${log.id}`}>
                      <div className="mt-0.5 bg-muted p-1.5 rounded-md">
                        {log.status === "error" ? (
                          <AlertCircle className="w-4 h-4 text-destructive" />
                        ) : log.status === "success" ? (
                          <CheckCircle2 className="w-4 h-4 text-green-500" />
                        ) : (
                          <Clock className="w-4 h-4 text-blue-500" />
                        )}
                      </div>
                      <div>
                        <p className="text-sm font-medium">
                          {log.entityName} <span className="text-muted-foreground font-normal capitalize">{log.action.replace('_', ' ')}</span>
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {new Date(log.createdAt).toLocaleString()}
                        </p>
                        {log.message && (
                          <p className="text-xs mt-1 text-muted-foreground">{log.message}</p>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>}
        </div>
      </div>
    </Layout>
  );
}
