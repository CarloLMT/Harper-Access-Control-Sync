import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Layout } from "@/components/layout";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Download, Search, ChevronLeft, ChevronRight, ClipboardList, User } from "lucide-react";
import { format } from "date-fns";

// ─── Types ────────────────────────────────────────────────────────────────────

interface ActivityLog {
  id: number;
  entityType: "resident" | "vehicle" | "credential" | "policy";
  entityId: number;
  entityName: string;
  action: "created" | "updated" | "deleted" | "synced" | "sync_failed" | "policy_assigned" | "policy_removed";
  status: "success" | "error" | "info";
  message: string | null;
  performedBy: string | null;
  createdAt: string;
}

interface AuditLogPage {
  entries: ActivityLog[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function actionLabel(action: ActivityLog["action"]): string {
  const labels: Record<ActivityLog["action"], string> = {
    created: "Created",
    updated: "Updated",
    deleted: "Deleted",
    synced: "Synced",
    sync_failed: "Sync Failed",
    policy_assigned: "Policy Assigned",
    policy_removed: "Policy Removed",
  };
  return labels[action] ?? action;
}

function actionColor(action: ActivityLog["action"]): string {
  switch (action) {
    case "created": return "bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-300 border-green-200 dark:border-green-800/50";
    case "updated": return "bg-blue-100 text-blue-800 dark:bg-blue-900/30 dark:text-blue-300 border-blue-200 dark:border-blue-800/50";
    case "deleted": return "bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-300 border-red-200 dark:border-red-800/50";
    case "synced": return "bg-purple-100 text-purple-800 dark:bg-purple-900/30 dark:text-purple-300 border-purple-200 dark:border-purple-800/50";
    case "sync_failed": return "bg-orange-100 text-orange-800 dark:bg-orange-900/30 dark:text-orange-300 border-orange-200 dark:border-orange-800/50";
    case "policy_assigned": return "bg-teal-100 text-teal-800 dark:bg-teal-900/30 dark:text-teal-300 border-teal-200 dark:border-teal-800/50";
    case "policy_removed": return "bg-yellow-100 text-yellow-800 dark:bg-yellow-900/30 dark:text-yellow-300 border-yellow-200 dark:border-yellow-800/50";
    default: return "bg-muted text-muted-foreground";
  }
}

function entityTypeColor(type: ActivityLog["entityType"]): string {
  switch (type) {
    case "resident": return "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300";
    case "vehicle": return "bg-indigo-100 text-indigo-700 dark:bg-indigo-900/30 dark:text-indigo-300";
    case "credential": return "bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300";
    case "policy": return "bg-cyan-100 text-cyan-700 dark:bg-cyan-900/30 dark:text-cyan-300";
    default: return "bg-muted text-muted-foreground";
  }
}

// ─── Build query string from filters ─────────────────────────────────────────

function buildQuery(params: Record<string, string | number | undefined>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== "" && v !== "all") p.set(k, String(v));
  }
  return p.toString() ? `?${p.toString()}` : "";
}

// ─── Main component ───────────────────────────────────────────────────────────

export default function AuditLog() {
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [entityType, setEntityType] = useState("all");
  const [action, setAction] = useState("all");
  const [performedBy, setPerformedBy] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");

  const limit = 50;

  const filterParams = {
    page,
    limit,
    search: search || undefined,
    entityType: entityType !== "all" ? entityType : undefined,
    action: action !== "all" ? action : undefined,
    performedBy: performedBy || undefined,
    from: from ? new Date(from).toISOString() : undefined,
    to: to ? new Date(to + "T23:59:59").toISOString() : undefined,
  };

  const { data, isLoading } = useQuery<AuditLogPage>({
    queryKey: ["audit-log", filterParams],
    queryFn: async () => {
      const res = await fetch(`/api/activity${buildQuery(filterParams)}`);
      if (!res.ok) throw new Error("Failed to load audit log");
      return res.json() as Promise<AuditLogPage>;
    },
    staleTime: 10_000,
  });

  function resetFilters() {
    setSearch("");
    setEntityType("all");
    setAction("all");
    setPerformedBy("");
    setFrom("");
    setTo("");
    setPage(1);
  }

  function applyFilter() {
    setPage(1);
  }

  function handleExport() {
    const exportParams = { ...filterParams };
    delete (exportParams as Record<string, unknown>)["page"];
    delete (exportParams as Record<string, unknown>)["limit"];
    window.location.href = `/api/activity/export${buildQuery(exportParams)}`;
  }

  const hasActiveFilters = search || entityType !== "all" || action !== "all" || performedBy || from || to;

  return (
    <Layout>
      <div className="max-w-7xl mx-auto p-6 space-y-6">

        {/* Header */}
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <ClipboardList className="h-6 w-6 text-primary" />
            <div>
              <h1 className="text-2xl font-bold">Audit Log</h1>
              <p className="text-muted-foreground text-sm">
                Complete record of all staff actions — who did what and when
              </p>
            </div>
          </div>
          <Button variant="outline" onClick={handleExport} className="gap-2">
            <Download className="w-4 h-4" />
            Export CSV
          </Button>
        </div>

        {/* Filters */}
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">Filter</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-3">
              <div className="relative xl:col-span-2">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
                <Input
                  placeholder="Search by name…"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && applyFilter()}
                  className="pl-9"
                />
              </div>

              <Select value={entityType} onValueChange={(v) => { setEntityType(v); setPage(1); }}>
                <SelectTrigger>
                  <SelectValue placeholder="Entity type" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All types</SelectItem>
                  <SelectItem value="resident">Resident</SelectItem>
                  <SelectItem value="vehicle">Vehicle</SelectItem>
                  <SelectItem value="credential">Credential</SelectItem>
                  <SelectItem value="policy">Policy</SelectItem>
                </SelectContent>
              </Select>

              <Select value={action} onValueChange={(v) => { setAction(v); setPage(1); }}>
                <SelectTrigger>
                  <SelectValue placeholder="Action" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All actions</SelectItem>
                  <SelectItem value="created">Created</SelectItem>
                  <SelectItem value="updated">Updated</SelectItem>
                  <SelectItem value="deleted">Deleted</SelectItem>
                  <SelectItem value="synced">Synced</SelectItem>
                  <SelectItem value="sync_failed">Sync Failed</SelectItem>
                  <SelectItem value="policy_assigned">Policy Assigned</SelectItem>
                  <SelectItem value="policy_removed">Policy Removed</SelectItem>
                </SelectContent>
              </Select>

              <div className="relative">
                <User className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
                <Input
                  placeholder="Staff username…"
                  value={performedBy}
                  onChange={(e) => setPerformedBy(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && applyFilter()}
                  className="pl-9"
                />
              </div>

              <div className="flex gap-2">
                <Input
                  type="date"
                  value={from}
                  onChange={(e) => { setFrom(e.target.value); setPage(1); }}
                  title="From date"
                  className="w-full"
                />
                <Input
                  type="date"
                  value={to}
                  onChange={(e) => { setTo(e.target.value); setPage(1); }}
                  title="To date"
                  className="w-full"
                />
              </div>
            </div>

            {hasActiveFilters && (
              <div className="mt-3 flex items-center gap-2">
                <span className="text-xs text-muted-foreground">Active filters:</span>
                {search && <Badge variant="secondary" className="text-xs">{`name: "${search}"`}</Badge>}
                {entityType !== "all" && <Badge variant="secondary" className="text-xs">type: {entityType}</Badge>}
                {action !== "all" && <Badge variant="secondary" className="text-xs">action: {action}</Badge>}
                {performedBy && <Badge variant="secondary" className="text-xs">{`by: "${performedBy}"`}</Badge>}
                {from && <Badge variant="secondary" className="text-xs">from: {from}</Badge>}
                {to && <Badge variant="secondary" className="text-xs">to: {to}</Badge>}
                <Button variant="ghost" size="sm" className="text-xs h-6 px-2" onClick={resetFilters}>
                  Clear all
                </Button>
              </div>
            )}
          </CardContent>
        </Card>

        {/* Results summary */}
        {!isLoading && data && (
          <div className="flex items-center justify-between text-sm text-muted-foreground">
            <span>
              {data.total.toLocaleString()} {data.total === 1 ? "entry" : "entries"}
              {hasActiveFilters ? " matching filters" : " total"}
            </span>
            <span>
              Page {data.page} of {data.totalPages || 1}
            </span>
          </div>
        )}

        {/* Table */}
        <Card>
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b bg-muted/50">
                    <th className="text-left px-4 py-3 font-medium text-muted-foreground w-40">When</th>
                    <th className="text-left px-4 py-3 font-medium text-muted-foreground w-28">By</th>
                    <th className="text-left px-4 py-3 font-medium text-muted-foreground w-28">Action</th>
                    <th className="text-left px-4 py-3 font-medium text-muted-foreground w-24">Type</th>
                    <th className="text-left px-4 py-3 font-medium text-muted-foreground">Name</th>
                    <th className="text-left px-4 py-3 font-medium text-muted-foreground w-48">Notes</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {isLoading && Array.from({ length: 15 }).map((_, i) => (
                    <tr key={i}>
                      <td className="px-4 py-3"><Skeleton className="h-4 w-32" /></td>
                      <td className="px-4 py-3"><Skeleton className="h-4 w-20" /></td>
                      <td className="px-4 py-3"><Skeleton className="h-5 w-20 rounded-full" /></td>
                      <td className="px-4 py-3"><Skeleton className="h-5 w-16 rounded-full" /></td>
                      <td className="px-4 py-3"><Skeleton className="h-4 w-40" /></td>
                      <td className="px-4 py-3"><Skeleton className="h-4 w-32" /></td>
                    </tr>
                  ))}

                  {!isLoading && data?.entries.length === 0 && (
                    <tr>
                      <td colSpan={6} className="px-4 py-12 text-center text-muted-foreground">
                        No activity entries found{hasActiveFilters ? " matching your filters" : ""}.
                      </td>
                    </tr>
                  )}

                  {!isLoading && data?.entries.map((entry) => (
                    <tr key={entry.id} className="hover:bg-muted/30 transition-colors">
                      <td className="px-4 py-3 text-muted-foreground text-xs whitespace-nowrap">
                        <div>{format(new Date(entry.createdAt), "MMM d, yyyy")}</div>
                        <div className="text-xs opacity-70">{format(new Date(entry.createdAt), "h:mm:ss a")}</div>
                      </td>
                      <td className="px-4 py-3">
                        {entry.performedBy ? (
                          <span className="inline-flex items-center gap-1 font-medium text-foreground">
                            <User className="w-3 h-3 text-muted-foreground" />
                            {entry.performedBy}
                          </span>
                        ) : (
                          <span className="text-muted-foreground text-xs italic">system</span>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium border ${actionColor(entry.action)}`}>
                          {actionLabel(entry.action)}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${entityTypeColor(entry.entityType)}`}>
                          {entry.entityType}
                        </span>
                      </td>
                      <td className="px-4 py-3 font-medium max-w-xs truncate" title={entry.entityName}>
                        {entry.entityName}
                      </td>
                      <td className="px-4 py-3 text-xs text-muted-foreground max-w-xs truncate" title={entry.message ?? ""}>
                        {entry.message ?? "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Pagination */}
            {data && data.totalPages > 1 && (
              <div className="flex items-center justify-between px-4 py-3 border-t">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  disabled={page <= 1}
                  className="gap-1"
                >
                  <ChevronLeft className="w-4 h-4" /> Previous
                </Button>
                <div className="flex gap-1">
                  {Array.from({ length: Math.min(7, data.totalPages) }, (_, i) => {
                    let pageNum: number;
                    if (data.totalPages <= 7) {
                      pageNum = i + 1;
                    } else if (page <= 4) {
                      pageNum = i + 1;
                    } else if (page >= data.totalPages - 3) {
                      pageNum = data.totalPages - 6 + i;
                    } else {
                      pageNum = page - 3 + i;
                    }
                    return (
                      <Button
                        key={pageNum}
                        variant={pageNum === page ? "default" : "ghost"}
                        size="sm"
                        className="w-8 h-8 p-0"
                        onClick={() => setPage(pageNum)}
                      >
                        {pageNum}
                      </Button>
                    );
                  })}
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setPage((p) => Math.min(data.totalPages, p + 1))}
                  disabled={page >= data.totalPages}
                  className="gap-1"
                >
                  Next <ChevronRight className="w-4 h-4" />
                </Button>
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </Layout>
  );
}
