import { useEffect, useState } from "react";
import { Link, useLocation } from "wouter";
import {
  useListResidents,
  useDeleteResident,
  getListResidentsQueryKey,
  getGetDashboardStatsQueryKey,
  useGetSyncStatus,
  getGetSyncStatusQueryKey,
} from "@workspace/api-client-react";
import { useQueryClient, useQuery } from "@tanstack/react-query";
import { useAuth } from "@/contexts/auth-context";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ResidentSyncProgress } from "@/components/resident-sync-progress";
import type { BulkSyncProgress } from "@/components/console-sync-progress";
import { retainVisibleSelection } from "@/lib/review-safety";
import { Layout } from "@/components/layout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useToast } from "@/hooks/use-toast";
import { Search, ClipboardCheck, MoreHorizontal, Trash2, ChevronLeft, ChevronRight, Info, RefreshCw, Server, X, AlertTriangle } from "lucide-react";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

const PAGE_SIZES = ["25", "50", "100", "all"] as const;

function syncStatusBadge(status: string) {
  return status === "error"
    ? <Badge variant="destructive">Error</Badge>
    : <Badge className="bg-yellow-100 text-yellow-800 border-yellow-300">Pending</Badge>;
}

function roleBadge(role: string) {
  const map: Record<string, string> = {
    resident: "bg-blue-100 text-blue-800 border-blue-200",
    staff: "bg-purple-100 text-purple-800 border-purple-200",
    vendor: "bg-orange-100 text-orange-800 border-orange-200",
    guest: "bg-gray-100 text-gray-700 border-gray-200",
  };
  return (
    <Badge className={map[role] ?? "bg-gray-100 text-gray-700 border-gray-200"}>
      {role.charAt(0).toUpperCase() + role.slice(1)}
    </Badge>
  );
}

export default function PendingRegistrations() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [, navigate] = useLocation();

  // Page, search and filters live in the URL so returning from a resident
  // (Back button, "Back to queue", or browser back) lands on the same page.
  const [initialQuery] = useState(() => new URLSearchParams(window.location.search));
  const [search, setSearch] = useState(() => initialQuery.get("q") ?? "");
  const [role, setRole] = useState(() => initialQuery.get("role") ?? "all");
  const [deleteId, setDeleteId] = useState<number | null>(null);
  const [pageSize, setPageSize] = useState<string>(() => {
    const size = initialQuery.get("size");
    return size && (PAGE_SIZES as readonly string[]).includes(size) ? size : "25";
  });
  const [currentPage, setCurrentPage] = useState(() => Math.max(1, parseInt(initialQuery.get("page") ?? "1", 10) || 1));
  const listQuery = new URLSearchParams();
  if (search) listQuery.set("q", search);
  if (role !== "all") listQuery.set("role", role);
  if (pageSize !== "25") listQuery.set("size", pageSize);
  if (currentPage > 1) listQuery.set("page", String(currentPage));
  const listQueryString = listQuery.toString();
  useEffect(() => {
    const url = `${window.location.pathname}${listQueryString ? `?${listQueryString}` : ""}`;
    if (url !== `${window.location.pathname}${window.location.search}`) window.history.replaceState(window.history.state, "", url);
  }, [listQueryString]);
  const { user } = useAuth();
  const isAdmin = user?.isAdmin === true;
  const [checkedIds, setCheckedIds] = useState<Set<number>>(new Set());
  const [showSyncPicker, setShowSyncPicker] = useState(false);
  const [syncAllSites, setSyncAllSites] = useState(false);
  const [selectedSiteSlugs, setSelectedSiteSlugs] = useState<Set<string>>(new Set());
  const [isStarting, setIsStarting] = useState(false);
  const [isStopping, setIsStopping] = useState(false);

  const listParams = {
    residentGroup: "pending_registrations" as const,
    search: search || undefined,
    role: role !== "all" ? (role as "resident" | "staff" | "vendor" | "guest") : undefined,
  };
  const { data: residents, isLoading, isError, refetch } = useListResidents(listParams, {
    query: { queryKey: getListResidentsQueryKey(listParams), refetchInterval: 15_000, refetchOnMount: "always" },
  });

  const deleteMutation = useDeleteResident();
  const { data: siteData } = useGetSyncStatus({ query: { queryKey: getGetSyncStatusQueryKey(), enabled: isAdmin } });
  const activeSites = siteData?.sites ?? [];

  // Bulk-sync progress is shared with the Residents page.
  const { data: jobProgress, isError: progressUnavailable } = useQuery<BulkSyncProgress>({
    enabled: isAdmin,
    queryKey: ["sync-job-progress"],
    queryFn: async ({ signal }) => {
      const res = await fetch(`${BASE}/api/sync/residents/progress`, { signal, credentials: "include" });
      if (!res.ok) throw new Error("Failed to fetch progress");
      return res.json() as Promise<BulkSyncProgress>;
    },
    refetchInterval: 3000,
    retry: false,
  });
  const syncActive = isStarting || jobProgress?.running === true;

  useEffect(() => {
    if (jobProgress?.running === false && jobProgress.total > 0) {
      queryClient.invalidateQueries({ queryKey: getListResidentsQueryKey() });
    }
  }, [jobProgress?.id, jobProgress?.running, queryClient]);

  // Drop selections that left the queue (synced, deleted, or filtered out).
  useEffect(() => {
    if (!residents) return;
    setCheckedIds((prev) => (prev.size === 0 ? prev : retainVisibleSelection(prev, residents.map((r) => r.id))));
  }, [residents]);

  const stopSync = async () => {
    if (!jobProgress?.id || !jobProgress.running || isStopping || jobProgress.stopRequested) return;
    setIsStopping(true);
    try {
      const response = await fetch(`${BASE}/api/sync/residents?jobId=${encodeURIComponent(jobProgress.id)}`, {
        method: "DELETE",
        credentials: "include",
      });
      if (!response.ok) throw new Error(response.status === 409 ? "The sync job has changed or finished." : "Could not stop sync");
      toast({ title: "Stopping sync", description: "The current resident will finish before the job stops." });
    } catch (error) {
      toast({ title: "Could not stop sync", description: error instanceof Error ? error.message : undefined, variant: "destructive" });
    } finally {
      await queryClient.invalidateQueries({ queryKey: ["sync-job-progress"] });
      setIsStopping(false);
    }
  };

  const openSyncPicker = () => {
    if (activeSites.length === 1) {
      setSyncAllSites(false);
      setSelectedSiteSlugs(new Set([activeSites[0]!.siteSlug]));
    } else {
      // Staff must choose destinations explicitly; nothing is preselected.
      setSyncAllSites(false);
      setSelectedSiteSlugs(new Set());
    }
    setShowSyncPicker(true);
  };

  const handleSyncSelected = async () => {
    const slugs = syncAllSites ? [] : Array.from(selectedSiteSlugs);
    const residentIds = Array.from(checkedIds);
    setShowSyncPicker(false);
    setIsStarting(true);
    try {
      const params = new URLSearchParams();
      for (const slug of slugs) params.append("siteSlug", slug);
      const qs = params.toString();
      const res = await fetch(`${BASE}/api/sync/residents${qs ? `?${qs}` : ""}`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ residentIds, approvePendingRegistrations: true }),
      });
      const data = await res.json().catch(() => ({})) as { total?: number; error?: string; batchId?: string | null; residentIds?: number[] };
      if (!res.ok) {
        const blocked = (data.residentIds ?? [])
          .map((id) => pendingResidents.find((r) => r.id === id))
          .filter((r): r is NonNullable<typeof r> => !!r)
          .map((r) => `${r.firstName} ${r.lastName}`);
        toast({
          title: data.error ?? "Sync failed",
          description: blocked.length > 0 ? `Unselect: ${blocked.slice(0, 5).join(", ")}${blocked.length > 5 ? ` and ${blocked.length - 5} more` : ""}` : undefined,
          variant: "destructive",
        });
        return;
      }
      setCheckedIds(new Set());
      queryClient.invalidateQueries({ queryKey: getListResidentsQueryKey() });
      queryClient.invalidateQueries({ queryKey: ["/api/sync/batches"] });
      toast({
        title: data.batchId ? `Batch ${data.batchId} started` : "Sync started",
        description: `${data.total ?? residentIds.length} registration${(data.total ?? residentIds.length) !== 1 ? "s" : ""} queued. Each one leaves this list once a site sync succeeds.`,
      });
    } catch {
      toast({ title: "Sync failed", variant: "destructive" });
    } finally {
      await queryClient.invalidateQueries({ queryKey: ["sync-job-progress"] });
      setIsStarting(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteId) return;
    try {
      await deleteMutation.mutateAsync({ id: deleteId });
      queryClient.invalidateQueries({ queryKey: getListResidentsQueryKey() });
      queryClient.invalidateQueries({ queryKey: getGetDashboardStatsQueryKey() });
      toast({ title: "Registration deleted" });
    } catch {
      toast({ title: "Failed to delete registration", variant: "destructive" });
    } finally {
      setDeleteId(null);
    }
  };

  // Membership is authoritative on the server, shared with dashboard/detail.
  // Newest registrations first; missing dates sink to the bottom.
  const pendingResidents = [...(residents ?? [])].sort((a, b) => {
    const ta = a.createdAt ? new Date(a.createdAt).getTime() : -Infinity;
    const tb = b.createdAt ? new Date(b.createdAt).getTime() : -Infinity;
    if (tb !== ta) return tb > ta ? 1 : -1;
    return b.id - a.id;
  });
  const total = pendingResidents.length;
  const pageSizeNum = pageSize === "all" ? Math.max(total, 1) : parseInt(pageSize, 10);
  const totalPages = Math.max(1, Math.ceil(total / pageSizeNum));
  const safePage = Math.min(currentPage, totalPages);
  const pageStart = total === 0 ? 0 : (safePage - 1) * pageSizeNum + 1;
  const pageEnd = Math.min(safePage * pageSizeNum, total);
  const paginatedResidents = pendingResidents.slice((safePage - 1) * pageSizeNum, safePage * pageSizeNum);

  const pageIds = paginatedResidents.map((r) => r.id);
  const allPageChecked = pageIds.length > 0 && pageIds.every((id) => checkedIds.has(id));
  const somePageChecked = !allPageChecked && pageIds.some((id) => checkedIds.has(id));
  const checkedCount = checkedIds.size;
  const unverifiedTenantCount = pendingResidents.filter(
    (r) => checkedIds.has(r.id) && r.residentType === "tenant" && !r.leaseExpiresAt,
  ).length;
  const toggleOne = (id: number) =>
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  const togglePage = () =>
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (allPageChecked) pageIds.forEach((id) => next.delete(id));
      else pageIds.forEach((id) => next.add(id));
      return next;
    });

  return (
    <Layout>
      <div className="space-y-6 max-w-7xl mx-auto">
        {/* Header */}
        <div className="flex items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
              <ClipboardCheck className="h-6 w-6 text-amber-600" />
              Tenant & Resident Pending Registrations
            </h1>
            <p className="text-muted-foreground mt-1">
              Residents who self-registered via the access form and are awaiting staff review.
            </p>
          </div>
          {!isLoading && !isError && total > 0 && (
            <Badge className="bg-amber-100 text-amber-800 border-amber-300 text-sm px-3 py-1 shrink-0">
              {total} awaiting review
            </Badge>
          )}
        </div>

        {/* Info banner */}
        <div className="flex items-start gap-3 rounded-lg border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-800">
          <Info className="h-4 w-4 mt-0.5 shrink-0 text-blue-600" />
          <span>
            These residents <strong>will not be synced to UniFi</strong> automatically. Open each record to review their
            details, assign credentials and access policies, then click <strong>Sync to UniFi</strong> to activate their
            access. Once a site sync succeeds, the resident leaves this queue.
            Remaining console errors are shown under <Link href="/residents" className="underline font-medium">Residents</Link>.
          </span>
        </div>

        {/* Filters */}
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative flex-1 min-w-[200px] max-w-sm">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              placeholder="Search by name, email, or unit…"
              className="pl-9"
              value={search}
              onChange={(e) => { setSearch(e.target.value); setCurrentPage(1); }}
            />
          </div>

          <Select value={role} onValueChange={(v) => { setRole(v); setCurrentPage(1); }}>
            <SelectTrigger className="w-36">
              <SelectValue placeholder="All Roles" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Roles</SelectItem>
              <SelectItem value="resident">Resident</SelectItem>
              <SelectItem value="staff">Staff</SelectItem>
              <SelectItem value="vendor">Vendor</SelectItem>
              <SelectItem value="guest">Guest</SelectItem>
            </SelectContent>
          </Select>

          <div className="ml-auto flex items-center gap-1.5">
            <span className="text-sm text-muted-foreground">Show:</span>
            {PAGE_SIZES.map((s) => (
              <Button
                key={s}
                size="sm"
                variant={pageSize === s ? "default" : "outline"}
                className="h-8 min-w-[2.5rem] px-2 text-xs"
                onClick={() => { setPageSize(s); setCurrentPage(1); }}
              >
                {s === "all" ? "All" : s}
              </Button>
            ))}
          </div>
        </div>

        {isAdmin && (
          <ResidentSyncProgress
            job={jobProgress}
            unavailable={progressUnavailable}
            starting={isStarting}
            stopping={isStopping}
            onStop={() => void stopSync()}
          />
        )}

        {isAdmin && checkedCount > 0 && (
          <div className="flex flex-wrap items-center gap-3 rounded-lg border bg-muted/40 px-4 py-2.5" data-testid="pending-selection-bar">
            <span className="text-sm font-medium">{checkedCount} selected</span>
            {checkedCount < total && (
              <Button variant="link" size="sm" className="h-auto p-0" onClick={() => setCheckedIds(new Set(pendingResidents.map((r) => r.id)))}>
                Select all {total}
              </Button>
            )}
            {unverifiedTenantCount > 0 && (
              <span className="flex items-center gap-1 text-xs text-amber-700">
                <AlertTriangle className="h-3.5 w-3.5" />
                {unverifiedTenantCount} tenant{unverifiedTenantCount !== 1 ? "s have" : " has"} no approved lease and will block the sync
              </span>
            )}
            <div className="ml-auto flex items-center gap-2">
              <Button variant="ghost" size="sm" onClick={() => setCheckedIds(new Set())}>
                <X className="h-4 w-4 mr-1" /> Clear
              </Button>
              <Button size="sm" onClick={openSyncPicker} disabled={syncActive} data-testid="btn-sync-selected-registrations">
                <RefreshCw className="h-4 w-4 mr-2" />
                {syncActive ? "Sync running…" : `Sync ${checkedCount} to UniFi`}
              </Button>
            </div>
          </div>
        )}

        {/* Table */}
        <div className="bg-card border rounded-lg overflow-hidden">
          <Table>
            <TableHeader>
              <TableRow>
                {isAdmin && (
                  <TableHead className="w-[40px]">
                    <Checkbox
                      aria-label="Select all on this page"
                      checked={allPageChecked ? true : somePageChecked ? "indeterminate" : false}
                      onCheckedChange={togglePage}
                    />
                  </TableHead>
                )}
                <TableHead>Name</TableHead>
                <TableHead>Unit</TableHead>
                <TableHead>Role</TableHead>
                <TableHead>Contact</TableHead>
                <TableHead>Registration Status</TableHead>
                <TableHead>Registered</TableHead>
                <TableHead className="w-[52px]"></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isError ? (
                <TableRow>
                  <TableCell colSpan={isAdmin ? 8 : 7} className="h-28 text-center text-destructive">
                    Could not load pending registrations.{" "}
                    <Button variant="outline" size="sm" onClick={() => refetch()}>Retry</Button>
                  </TableCell>
                </TableRow>
              ) : isLoading ? (
                Array.from({ length: 5 }).map((_, i) => (
                  <TableRow key={i}>
                    {Array.from({ length: isAdmin ? 8 : 7 }).map((_, j) => (
                      <TableCell key={j}><Skeleton className="h-5 w-24" /></TableCell>
                    ))}
                  </TableRow>
                ))
              ) : paginatedResidents?.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={isAdmin ? 8 : 7} className="h-28 text-center text-muted-foreground">
                    {search || role !== "all"
                      ? "No registrations match your filters."
                      : "No pending registrations — all clear!"}
                  </TableCell>
                </TableRow>
              ) : (
                paginatedResidents?.map((r) => (
                  <TableRow
                    key={r.id}
                    className="hover:bg-muted/40 cursor-pointer"
                    onClick={() => navigate(`/residents/${r.id}?from=pending-registrations${listQueryString ? `&list=${encodeURIComponent(listQueryString)}` : ""}`)}
                    data-state={checkedIds.has(r.id) ? "selected" : undefined}
                  >
                    {isAdmin && (
                      <TableCell onClick={(e) => e.stopPropagation()}>
                        <Checkbox
                          aria-label={`Select ${r.firstName} ${r.lastName}`}
                          checked={checkedIds.has(r.id)}
                          onCheckedChange={() => toggleOne(r.id)}
                        />
                      </TableCell>
                    )}
                    <TableCell>
                      <div className="flex items-center gap-2">
                        <span className="font-medium">{r.firstName} {r.lastName}</span>
                        {r.residentType === "tenant" && (
                          <Badge variant="outline" className="text-xs border-blue-300 text-blue-700 bg-blue-50">
                            Tenant
                          </Badge>
                        )}
                      </div>
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {r.unitNumber || <span className="italic text-muted-foreground/60">—</span>}
                    </TableCell>
                    <TableCell>{roleBadge(r.role)}</TableCell>
                    <TableCell className="text-sm text-muted-foreground">
                      <div>{r.email || "—"}</div>
                      {r.phone && <div className="text-xs">{r.phone}</div>}
                    </TableCell>
                    <TableCell>{syncStatusBadge(r.syncStatus)}</TableCell>
                    <TableCell className="text-sm text-muted-foreground">
                      {r.createdAt
                        ? new Date(r.createdAt).toLocaleDateString()
                        : "—"}
                    </TableCell>
                    <TableCell onClick={(e) => e.stopPropagation()}>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button variant="ghost" size="icon" className="h-8 w-8">
                            <MoreHorizontal className="h-4 w-4" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem
                            className="text-destructive focus:text-destructive gap-2"
                            onClick={() => setDeleteId(r.id)}
                          >
                            <Trash2 className="h-4 w-4" />
                            Delete
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>

        {/* Pagination */}
        {total > 0 && (
          <div className="flex items-center justify-between text-sm text-muted-foreground">
            <span>
              {pageSize === "all"
                ? `Showing all ${total}`
                : `${pageStart}–${pageEnd} of ${total}`}
            </span>
            {pageSize !== "all" && (
              <div className="flex items-center gap-1.5">
                <Button
                  variant="outline"
                  size="sm"
                  className="h-8 px-2"
                  disabled={safePage <= 1}
                  onClick={() => setCurrentPage((p) => p - 1)}
                >
                  <ChevronLeft className="h-4 w-4" />
                  Prev
                </Button>
                <span className="px-2">
                  Page {safePage} of {totalPages}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-8 px-2"
                  disabled={safePage >= totalPages}
                  onClick={() => setCurrentPage((p) => p + 1)}
                >
                  Next
                  <ChevronRight className="h-4 w-4" />
                </Button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Site picker for selected registrations */}
      <Dialog open={showSyncPicker} onOpenChange={setShowSyncPicker}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Sync {checkedCount} registration{checkedCount !== 1 ? "s" : ""} to UniFi</DialogTitle>
            <DialogDescription>
              This approves the selected self-registrations and pushes them to the chosen sites.
              Make sure each one has been reviewed first.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2 py-1">
            {activeSites.length !== 1 && (
              <label className="flex items-center gap-3 p-3 rounded-lg border cursor-pointer hover:bg-muted/50">
                <Checkbox
                  checked={syncAllSites}
                  onCheckedChange={(c) => { setSyncAllSites(!!c); if (c) setSelectedSiteSlugs(new Set()); }}
                />
                <div className="flex-1 min-w-0">
                  <div className="text-sm font-semibold">All Sites</div>
                  <div className="text-xs text-muted-foreground">Push to every active UniFi site</div>
                </div>
              </label>
            )}
            {activeSites.length > 1 && (
              <p className="text-xs text-muted-foreground px-1 pt-1">Or choose specific sites:</p>
            )}
            {(
              <div className="space-y-1.5">
                {activeSites.length === 0 ? (
                  <p className="text-xs text-muted-foreground px-3 py-2">No active sites configured</p>
                ) : activeSites.map((site) => (
                  <label key={site.siteSlug} className="flex items-center gap-3 p-3 rounded-lg border cursor-pointer hover:bg-muted/50">
                    <Checkbox
                      checked={syncAllSites || selectedSiteSlugs.has(site.siteSlug)}
                      disabled={activeSites.length === 1}
                      onCheckedChange={(c) => {
                        setSyncAllSites(false);
                        setSelectedSiteSlugs((prev) => {
                        const next = new Set(prev);
                        if (c) next.add(site.siteSlug); else next.delete(site.siteSlug);
                        // Unchecking one site while "All Sites" was on keeps the others.
                        if (syncAllSites) {
                          const rest = new Set(activeSites.map((x) => x.siteSlug));
                          if (!c) rest.delete(site.siteSlug);
                          return rest;
                        }
                        return next;
                      });
                      }}
                    />
                    <Server className="w-4 h-4 text-muted-foreground shrink-0" />
                    <div className="flex-1 min-w-0">
                      <div className="text-sm font-medium">{site.siteName}</div>
                      {!site.tokenConfigured && <div className="text-xs text-amber-700">No token configured</div>}
                    </div>
                  </label>
                ))}
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowSyncPicker(false)}>Cancel</Button>
            <Button onClick={() => void handleSyncSelected()} disabled={syncActive || (!syncAllSites && selectedSiteSlugs.size === 0)}>
              <RefreshCw className="w-4 h-4 mr-2" />
              Start Sync
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete confirm */}
      <AlertDialog open={deleteId !== null} onOpenChange={(open) => { if (!open) setDeleteId(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this registration?</AlertDialogTitle>
            <AlertDialogDescription>
              This will permanently remove the self-registration record. This cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => void handleDelete()}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Layout>
  );
}
