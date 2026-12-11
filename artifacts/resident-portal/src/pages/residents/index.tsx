import { useState, useEffect } from "react";
import { useAuth } from "@/contexts/auth-context";
import { isImportedFromUniFi, loadResidentList, residentListScope, siteStatusLabel, type ResidentView } from "@/lib/resident-list-request";
import { residentExportBody, residentsForSiteView } from "@/lib/resident-export-selection";
import { retainVisibleSelection } from "@/lib/review-safety";
import { Link } from "wouter";
import {
  useListResidents,
  useDeleteResident,
  useBulkDeleteResidents,
  useArchiveResident,
  useUnarchiveResident,
  useUpdateResident,
  getListResidentsQueryKey,
  useGetSyncStatus,
  useListAccessPolicies,
  useListGroups,
  useBulkAssignPolicies,
  useBulkAssignGroups,
  useBulkRemovePolicies,
} from "@workspace/api-client-react";
import { useQueryClient, useQuery } from "@tanstack/react-query";
import { Layout } from "@/components/layout";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Search, Plus, MoreHorizontal, RefreshCw, Trash2, Edit, Archive, ArchiveRestore, Server, X, ClipboardList, Home, ChevronLeft, ChevronRight, ChevronDown, Users, Shield, Download, FlaskConical } from "lucide-react";
import { SyncDryRunDialog } from "@/components/sync-dry-run-dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useToast } from "@/hooks/use-toast";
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
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ResidentSyncProgress } from "@/components/resident-sync-progress";
import { SyncSessionReport } from "@/components/sync-session-report";
import type { BulkSyncProgress } from "@/components/console-sync-progress";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ResidentSheet } from "@/components/resident-sheet";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

type SiteAccount = {
  siteId: number;
  siteSlug: string;
  siteName: string;
  unifiUserId: string | null;
  syncStatus: "synced" | "pending" | "error" | "not_synced";
  syncError: string | null;
  syncedAt: string | null;
};

function NoConnectionBadge({ account, residentId }: { account: SiteAccount; residentId: number }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button type="button" className="rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={(event) => event.stopPropagation()}>
          <Badge
            variant="outline"
            className="bg-gray-100 text-gray-800 border-none text-xs"
            data-testid={`site-flag-${residentId}-${account.siteSlug}`}
          >
            {account.siteName} · No connection recorded
          </Badge>
        </button>
      </TooltipTrigger>
      <TooltipContent className="max-w-xs">
        No stored account mapping for this gate. This does not prove the resident is absent from the controller or has no access. Stored records are not live verification.
      </TooltipContent>
    </Tooltip>
  );
}

export default function Residents() {
  const { user } = useAuth();
  const initialSelfRegistered = new URLSearchParams(window.location.search).get("selfRegistered") === "true";
  const [residentGroup, setResidentGroup] = useState<ResidentView>(
    initialSelfRegistered ? "new_registrations" : "all",
  );
  const [search, setSearch] = useState("");
  const [role, setRole] = useState<string>("all");
  const [syncStatus, setSyncStatus] = useState<string>("all");
  const [hasFilter, setHasFilter] = useState<string>("all");
  const [residentTypeFilter, setResidentTypeFilter] = useState<string>("all");
  const [syncBatchFilter, setSyncBatchFilter] = useState<string>("all");
  const [policyFilters, setPolicyFilters] = useState<Set<number>>(new Set());
  const [selectedSiteSlug, setSelectedSiteSlug] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [selfRegisteredOnly, setSelfRegisteredOnly] = useState(initialSelfRegistered);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [deleteId, setDeleteId] = useState<number | null>(null);
  const [archiveId, setArchiveId] = useState<number | null>(null);
  const [isSyncingAll, setIsSyncingAll] = useState(false);
  const [isStopping, setIsStopping] = useState(false);
  const [showSyncPicker, setShowSyncPicker] = useState(false);
  const [syncMode, setSyncMode] = useState<"all" | "selected">("all");
  const [syncAllSites, setSyncAllSites] = useState(true);
  const [selectedSiteSlugs, setSelectedSiteSlugs] = useState<Set<string>>(new Set());
  const [checkedIds, setCheckedIds] = useState<Set<number>>(new Set());
  const [dryRunIds, setDryRunIds] = useState<number[] | null>(null);
  const [showBulkDeleteConfirm, setShowBulkDeleteConfirm] = useState(false);
  const [showBulkAssignPolicies, setShowBulkAssignPolicies] = useState(false);
  const [showBulkRemovePolicies, setShowBulkRemovePolicies] = useState(false);
  const [showBulkAssignGroups, setShowBulkAssignGroups] = useState(false);
  const [bulkPolicyIds, setBulkPolicyIds] = useState<Set<number>>(new Set());
  const [bulkRemovePolicyIds, setBulkRemovePolicyIds] = useState<Set<number>>(new Set());
  const [bulkGroupIds, setBulkGroupIds] = useState<Set<number>>(new Set());
  const [pageSize, setPageSize] = useState<string>("25");
  const [currentPage, setCurrentPage] = useState(1);
  const [showExportConfirm, setShowExportConfirm] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const residentParams = {
    search: search || undefined,
    role: role !== "all" ? (role as "resident" | "staff" | "vendor" | "guest") : undefined,
    syncStatus: !showArchived && !selectedSiteSlug && syncStatus !== "all" && syncStatus !== "needs_attention"
      ? (syncStatus as "synced" | "pending" | "error" | "not_synced")
      : undefined,
    hasFilter: hasFilter !== "all" ? (hasFilter as "has_vehicle" | "no_vehicle" | "has_ez_tag" | "has_toll_tag" | "has_credential" | "no_credential") : undefined,
    ...residentListScope(residentGroup, showArchived),
    selfRegistered: undefined,
    residentType: residentTypeFilter !== "all" ? (residentTypeFilter as "tenant" | "non_tenant") : undefined,
    policyIds: policyFilters.size > 0 ? Array.from(policyFilters).join(",") : undefined,
    syncBatch: syncBatchFilter !== "all" ? syncBatchFilter : undefined,
    linkedSite: !showArchived ? selectedSiteSlug ?? undefined : undefined,
  };
  const { data: residentResults, isLoading, isFetching: residentsFetching, isError: residentsError, error: residentLoadError, refetch: retryResidents } = useListResidents(residentParams, {
    query: {
      queryKey: getListResidentsQueryKey(residentParams),
      queryFn: ({ signal }) => loadResidentList(residentParams, signal),
      retry: false,
    },
  });
  const residents = residentsForSiteView(
    residentResults as (NonNullable<typeof residentResults>[number] & { siteAccounts?: SiteAccount[] })[] | undefined,
    selectedSiteSlug,
    syncStatus,
  );

  const { data: syncBatches = [] } = useQuery({
    enabled: user?.isAdmin === true,
    queryKey: ["/api/sync/batches"],
    queryFn: async () => {
      const response = await fetch("/api/sync/batches");
      if (!response.ok) throw new Error("Failed to load sync batches");
      return response.json() as Promise<Array<{
        id: string;
        status: string;
        siteSlugs: string[];
        residentCount: number;
        createdAt: string;
        finishedAt: string | null;
      }>>;
    },
  });

  const { data: allPolicies } = useListAccessPolicies();
  const { data: allGroups } = useListGroups();

  // Count archived residents for badge (always fetch without filters)
  const { data: archivedResidents } = useListResidents({ archived: "true" }, {
    query: {
      queryKey: getListResidentsQueryKey({ archived: "true" }),
      queryFn: ({ signal }) => loadResidentList({ archived: "true" }, signal),
      retry: false,
    },
  });
  const archivedCount = archivedResidents?.length ?? 0;

  // Keep URL in sync with selfRegisteredOnly filter
  useEffect(() => {
    const url = new URL(window.location.href);
    if (selfRegisteredOnly) {
      url.searchParams.set("selfRegistered", "true");
    } else {
      url.searchParams.delete("selfRegistered");
    }
    window.history.replaceState(null, "", url.toString());
  }, [selfRegisteredOnly]);

  // Reset to page 1 whenever filters or the page size change
  useEffect(() => {
    setCurrentPage(1);
  }, [search, role, syncStatus, hasFilter, residentTypeFilter, residentGroup, syncBatchFilter, policyFilters, showArchived, selfRegisteredOnly, pageSize, selectedSiteSlug]);

  // Clear selection when any filter changes (avoids stale selections from a different result set)
  useEffect(() => {
    setCheckedIds(new Set());
    setShowExportConfirm(false);
    setShowBulkDeleteConfirm(false);
    setShowBulkAssignPolicies(false);
    setShowBulkRemovePolicies(false);
    setShowBulkAssignGroups(false);
    setShowSyncPicker(false);
  }, [search, role, syncStatus, hasFilter, residentTypeFilter, residentGroup, syncBatchFilter, policyFilters, showArchived, selfRegisteredOnly, selectedSiteSlug]);

  // Prune selected IDs that no longer appear in the current result set
  useEffect(() => {
    if (!residents) return;
    setCheckedIds((prev) => {
      if (prev.size === 0) return prev;
      return retainVisibleSelection(prev, residents.map((r) => r.id));
    });
  }, [residents]);

  const deleteMutation = useDeleteResident();
  const bulkDeleteMutation = useBulkDeleteResidents();
  const bulkAssignPoliciesMutation = useBulkAssignPolicies();
  const bulkRemovePoliciesMutation = useBulkRemovePolicies();
  const bulkAssignGroupsMutation = useBulkAssignGroups();
  const archiveMutation = useArchiveResident();
  const unarchiveMutation = useUnarchiveResident();
  const updateMutation = useUpdateResident();

  const handleToggleTenant = async (id: number, isTenant: boolean) => {
    try {
      await updateMutation.mutateAsync({ id, data: { residentType: isTenant ? null : "tenant" } as any });
      queryClient.invalidateQueries({ queryKey: getListResidentsQueryKey() });
      toast({ title: isTenant ? "Tenant status removed" : "Marked as tenant" });
    } catch {
      toast({ title: "Failed to update", variant: "destructive" });
    }
  };

  const { data: siteData } = useGetSyncStatus();
  const activeSites = siteData?.sites ?? [];
  const selectedSite = selectedSiteSlug
    ? activeSites.find((site) => site.siteSlug === selectedSiteSlug)
    : undefined;
  const exportScope = selectedSiteSlug ? selectedSite?.siteName ?? selectedSiteSlug : "All sites";

  useEffect(() => {
    if (selectedSiteSlug && siteData && !activeSites.some((site) => site.siteSlug === selectedSiteSlug)) {
      setSelectedSiteSlug(null);
      setSyncStatus("all");
    }
  }, [activeSites, selectedSiteSlug, siteData]);

  // Poll bulk-sync job progress so the bar stays visible after a page reload.
  const { data: jobProgress, isError: progressUnavailable } = useQuery<BulkSyncProgress>({
    enabled: user?.isAdmin === true,
    queryKey: ["sync-job-progress"],
    queryFn: async ({ signal }) => {
      const res = await fetch(`${BASE}/api/sync/residents/progress`, { signal, credentials: "include" });
      if (!res.ok) throw new Error("Failed to fetch progress");
      return res.json() as Promise<BulkSyncProgress>;
    },
    refetchInterval: 3000,
    retry: false,
  });

  // Refresh the list when a running job finishes.
  useEffect(() => {
    if (jobProgress?.running === false && jobProgress.total > 0) {
      queryClient.invalidateQueries({ queryKey: getListResidentsQueryKey() });
    }
  }, [jobProgress?.id, jobProgress?.running, queryClient]);

  const stopSync = async () => {
    if (!jobProgress?.id || !jobProgress.running || progressUnavailable || isStopping || jobProgress.stopRequested) return;
    setIsStopping(true);
    try {
      const response = await fetch(`${BASE}/api/sync/residents?jobId=${encodeURIComponent(jobProgress.id)}`, {
        method: "DELETE",
        credentials: "include",
      });
      if (!response.ok) {
        throw new Error(response.status === 409 ? "The sync job has changed or finished. Progress is being refreshed." : "Could not stop sync");
      }
      toast({ title: "Stopping sync", description: "The current resident will finish before the job stops." });
    } catch (error) {
      toast({ title: "Could not stop sync", description: error instanceof Error ? error.message : undefined, variant: "destructive" });
    } finally {
      await queryClient.invalidateQueries({ queryKey: ["sync-job-progress"] });
      setIsStopping(false);
    }
  };

  // True while the POST is in flight OR while the server-side job is running.
  const syncActive = isSyncingAll || jobProgress?.running === true;

  const totalResidents = residents?.length ?? 0;
  const pageSizeNum = pageSize === "all" ? Math.max(totalResidents, 1) : parseInt(pageSize, 10);
  const totalPages = Math.max(1, Math.ceil(totalResidents / pageSizeNum));
  const safeCurrentPage = Math.min(currentPage, totalPages);
  const pageStart = totalResidents === 0 ? 0 : (safeCurrentPage - 1) * pageSizeNum + 1;
  const pageEnd = Math.min(safeCurrentPage * pageSizeNum, totalResidents);
  const paginatedResidents = residents?.slice((safeCurrentPage - 1) * pageSizeNum, safeCurrentPage * pageSizeNum);

  // "Select all" operates only on the current page — never the full DB list
  const pageIds = paginatedResidents?.map((r) => r.id) ?? [];
  const allChecked = pageIds.length > 0 && pageIds.every((id) => checkedIds.has(id));
  const someChecked = pageIds.some((id) => checkedIds.has(id)) && !allChecked;

  const toggleAll = () => {
    if (allChecked) {
      setCheckedIds(new Set());
    } else {
      setCheckedIds(new Set(pageIds));
    }
  };

  const selectN = (n: number | "all") => {
    const ids = n === "all"
      ? (residents ?? []).map((r) => r.id)
      : (residents ?? []).slice(0, n).map((r) => r.id);
    setCheckedIds(new Set(ids));
  };

  const toggleOne = (id: number) => {
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const invalidateResidents = () => {
    queryClient.invalidateQueries({ queryKey: getListResidentsQueryKey() });
    queryClient.invalidateQueries({ queryKey: getListResidentsQueryKey({ archived: "true" }) });
  };

  const handleDelete = async () => {
    if (!deleteId) return;
    try {
      await deleteMutation.mutateAsync({ id: deleteId });
      invalidateResidents();
      if (selectedId === deleteId) setSelectedId(null);
      setCheckedIds((prev) => { const n = new Set(prev); n.delete(deleteId); return n; });
      toast({ title: "Resident deleted" });
    } catch {
      toast({ title: "Failed to delete resident", variant: "destructive" });
    } finally {
      setDeleteId(null);
    }
  };

  const handleArchive = async () => {
    if (!archiveId) return;
    try {
      await archiveMutation.mutateAsync({ id: archiveId });
      invalidateResidents();
      if (selectedId === archiveId) setSelectedId(null);
      setCheckedIds((prev) => { const n = new Set(prev); n.delete(archiveId); return n; });
      toast({ title: "Resident archived", description: "Their UniFi access has been suspended." });
    } catch (e) {
      toast({ title: "Failed to archive resident", variant: "destructive" });
    } finally {
      setArchiveId(null);
    }
  };

  const handleRestore = async (id: number) => {
    try {
      await unarchiveMutation.mutateAsync({ id });
      invalidateResidents();
      toast({ title: "Resident restored", description: "They have been returned to active status." });
    } catch (e) {
      toast({ title: "Failed to restore resident", variant: "destructive" });
    }
  };

  const handleBulkDelete = async () => {
    const ids = Array.from(checkedIds);
    try {
      const result = await bulkDeleteMutation.mutateAsync({ data: { ids } });
      invalidateResidents();
      setCheckedIds(new Set());
      if (selectedId && checkedIds.has(selectedId)) setSelectedId(null);
      const msg = result.failed > 0
        ? `${result.deleted} deleted, ${result.failed} failed`
        : `${result.deleted} resident${result.deleted !== 1 ? "s" : ""} deleted`;
      toast({ title: msg });
    } catch {
      toast({ title: "Bulk delete failed", variant: "destructive" });
    } finally {
      setShowBulkDeleteConfirm(false);
    }
  };

  const handleBulkAssignPolicies = async () => {
    if (bulkPolicyIds.size === 0) return;
    try {
      const result = await bulkAssignPoliciesMutation.mutateAsync({
        data: { residentIds: Array.from(checkedIds), policyIds: Array.from(bulkPolicyIds) },
      });
      queryClient.invalidateQueries({ queryKey: getListResidentsQueryKey() });
      const skippedMsg = result.skipped > 0 ? `, ${result.skipped} already assigned` : "";
      toast({ title: "Policies assigned", description: `${result.assigned} new assignment${result.assigned !== 1 ? "s" : ""}${skippedMsg}` });
    } catch {
      toast({ title: "Failed to assign policies", variant: "destructive" });
    } finally {
      setShowBulkAssignPolicies(false);
      setBulkPolicyIds(new Set());
    }
  };

  const handleBulkRemovePolicies = async () => {
    if (bulkRemovePolicyIds.size === 0) return;
    try {
      const result = await bulkRemovePoliciesMutation.mutateAsync({
        data: { residentIds: Array.from(checkedIds), policyIds: Array.from(bulkRemovePolicyIds) },
      });
      queryClient.invalidateQueries({ queryKey: getListResidentsQueryKey() });
      toast({ title: "Policies removed", description: `${result.removed} assignment${result.removed !== 1 ? "s" : ""} removed` });
    } catch {
      toast({ title: "Failed to remove policies", variant: "destructive" });
    } finally {
      setShowBulkRemovePolicies(false);
      setBulkRemovePolicyIds(new Set());
    }
  };

  const handleBulkAssignGroups = async () => {
    if (bulkGroupIds.size === 0) return;
    try {
      const result = await bulkAssignGroupsMutation.mutateAsync({
        data: { residentIds: Array.from(checkedIds), groupIds: Array.from(bulkGroupIds) },
      });
      queryClient.invalidateQueries({ queryKey: getListResidentsQueryKey() });
      const skippedMsg = result.skipped > 0 ? `, ${result.skipped} already assigned` : "";
      toast({ title: "Groups assigned", description: `${result.assigned} new assignment${result.assigned !== 1 ? "s" : ""}${skippedMsg}` });
    } catch {
      toast({ title: "Failed to assign groups", variant: "destructive" });
    } finally {
      setShowBulkAssignGroups(false);
      setBulkGroupIds(new Set());
    }
  };

  const handleExport = async () => {
    if (!residents?.length || isLoading || residentsError || isExporting) return;
    setIsExporting(true);
    try {
      const response = await fetch(`${BASE}/api/residents/export`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(residentExportBody(residents, selectedSiteSlug)),
      });
      if (!response.ok) {
        const contentType = response.headers.get("content-type") ?? "";
        const detail = contentType.includes("application/json")
          ? ((await response.json()) as { error?: string }).error
          : await response.text();
        throw new Error(detail || "The resident export could not be created.");
      }

      const blob = await response.blob();
      const href = URL.createObjectURL(blob);
      const link = document.createElement("a");
      const scope = (selectedSiteSlug ?? "all-sites").replace(/[^a-zA-Z0-9_-]/g, "-");
      const date = new Date().toISOString().slice(0, 10);
      link.href = href;
      link.download = `residents-${scope}-${date}.csv`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(href);
      setShowExportConfirm(false);
      toast({
        title: "Resident CSV downloaded",
        description: `${residents.length} filtered resident${residents.length !== 1 ? "s" : ""} exported from ${exportScope}.`,
      });
    } catch (error) {
      toast({
        title: "Export failed",
        description: error instanceof Error ? error.message : "The resident export could not be created.",
        variant: "destructive",
      });
    } finally {
      setIsExporting(false);
    }
  };

  const buildSyncUrl = (slugs?: string[]) => {
    const url = new URL("/api/sync/residents", window.location.origin);
    if (slugs && slugs.length > 0) {
      for (const slug of slugs) url.searchParams.append("siteSlug", slug);
    }
    return url.toString();
  };

  const makeSiteLabel = (slugs?: string[]) =>
    slugs && slugs.length > 0
      ? slugs.length === 1
        ? `to ${activeSites.find((s) => s.siteSlug === slugs[0])?.siteName ?? slugs[0]}`
        : `to ${slugs.length} sites`
      : "to all sites";

  const handleSyncAll = async (slugs?: string[]) => {
    setShowSyncPicker(false);
    setIsSyncingAll(true);
    try {
      const res = await fetch(buildSyncUrl(slugs), { method: "POST" });
      const data = await res.json() as { total?: number; running?: boolean; alreadySynced?: boolean; error?: string; batchId?: string | null };
      if (!res.ok) {
        toast({ title: data.error ?? "Sync failed", variant: "destructive" });
        return;
      }
      if (data.alreadySynced || data.total === 0) {
        toast({ title: "Nothing to sync", description: "All residents are already up to date." });
      } else {
        queryClient.invalidateQueries({ queryKey: getListResidentsQueryKey() });
        queryClient.invalidateQueries({ queryKey: ["/api/sync/batches"] });
        toast({
          title: data.batchId ? `Batch ${data.batchId} started` : "Sync started",
          description: `${data.total ?? 0} resident${data.total !== 1 ? "s" : ""} queued ${makeSiteLabel(slugs)}`,
        });
      }
    } catch {
      toast({ title: "Sync failed", variant: "destructive" });
    } finally {
      await queryClient.cancelQueries({ queryKey: ["sync-job-progress"] });
      await queryClient.invalidateQueries({ queryKey: ["sync-job-progress"] });
      setIsSyncingAll(false);
    }
  };

  const handleSyncSelected = async (residentIds: number[], slugs?: string[]) => {
    setShowSyncPicker(false);
    setIsSyncingAll(true);
    try {
      const res = await fetch(buildSyncUrl(slugs), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ residentIds }),
      });
      const data = await res.json() as { total?: number; running?: boolean; alreadySynced?: boolean; error?: string; batchId?: string | null };
      if (!res.ok) {
        toast({ title: data.error ?? "Sync failed", variant: "destructive" });
        return;
      }
      if (data.alreadySynced || data.total === 0) {
        toast({ title: "Nothing to sync", description: "Selected residents are already up to date." });
      } else {
        queryClient.invalidateQueries({ queryKey: getListResidentsQueryKey() });
        queryClient.invalidateQueries({ queryKey: ["/api/sync/batches"] });
        if (data.batchId) {
          setCheckedIds(new Set());
          setSyncBatchFilter("unassigned");
        }
        toast({
          title: data.batchId ? `Batch ${data.batchId} started` : "Sync started",
          description: `${data.total ?? 0} resident${data.total !== 1 ? "s" : ""} queued ${makeSiteLabel(slugs)}${data.batchId ? ". The list now shows residents not assigned to a batch." : ""}`,
        });
      }
    } catch {
      toast({ title: "Sync failed", variant: "destructive" });
    } finally {
      await queryClient.cancelQueries({ queryKey: ["sync-job-progress"] });
      await queryClient.invalidateQueries({ queryKey: ["sync-job-progress"] });
      setIsSyncingAll(false);
    }
  };

  const openPickerWithDefaults = () => {
    if (activeSites.length === 1) {
      setSyncAllSites(false);
      setSelectedSiteSlugs(new Set([activeSites[0]!.siteSlug]));
    } else {
      setSyncAllSites(false);
      setSelectedSiteSlugs(new Set());
    }
    setShowSyncPicker(true);
  };

  const openSyncPicker = () => {
    setSyncMode("all");
    openPickerWithDefaults();
  };

  const openSyncSelectedPicker = () => {
    setSyncMode("selected");
    openPickerWithDefaults();
  };

  const confirmSync = () => {
    const slugs = syncAllSites ? undefined : Array.from(selectedSiteSlugs);
    if (syncMode === "selected") {
      void handleSyncSelected(Array.from(checkedIds), slugs);
    } else {
      void handleSyncAll(slugs);
    }
  };

  const switchTab = (archived: boolean) => {
    setShowArchived(archived);
    if (archived) {
      setResidentGroup("all");
      setSelfRegisteredOnly(false);
    }
    setSelectedSiteSlug(null);
    setCheckedIds(new Set());
    setSelectedId(null);
    setSearch("");
    setSyncBatchFilter("all");
    setSyncStatus("all");
    setHasFilter("all");
  };

  const switchResidentGroup = (group: ResidentView) => {
    setShowArchived(false);
    setResidentGroup(group);
    setSelfRegisteredOnly(group === "new_registrations");
    setCheckedIds(new Set());
    setSelectedId(null);
    setSyncBatchFilter("all");
  };

  const switchSite = (siteSlug: string | null) => {
    setSelectedSiteSlug(siteSlug);
    setSyncStatus("all");
    setCheckedIds(new Set());
    setSelectedId(null);
  };

  const getStatusColor = (status: string) => {
    switch (status) {
      case "synced": return "bg-green-100 text-green-800";
      case "pending": return "bg-yellow-100 text-yellow-800";
      case "error": return "bg-red-100 text-red-800";
      default: return "bg-gray-100 text-gray-800";
    }
  };

  const checkedCount = checkedIds.size;

  return (
    <Layout>
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row justify-between gap-4">
          <div className="flex items-center gap-3">
            <h1 className="text-3xl font-bold tracking-tight">Residents</h1>
            {archivedCount > 0 && !showArchived && (
              <button
                onClick={() => switchTab(true)}
                className="inline-flex items-center gap-1.5 rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-medium text-amber-800 hover:bg-amber-200 dark:bg-amber-900/30 dark:text-amber-300 dark:hover:bg-amber-900/50 transition-colors"
                title="View archived residents"
              >
                <Archive className="w-3 h-3" />
                {archivedCount} archived
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setShowExportConfirm(true)}
              disabled={isLoading || residentsError || !residents?.length || isExporting}
              title={`Export every filtered resident from ${exportScope}, across all pages`}
              data-testid="button-export-filtered-residents"
            >
              <Download className="w-4 h-4 mr-2" />
              {isExporting ? "Exporting…" : `Export CSV · ${exportScope}`}
            </Button>
            {!showArchived && residentGroup === "sync_eligible" && (
              <Button
                variant="outline"
                onClick={openSyncPicker}
                disabled={!user?.isAdmin || syncActive}
                data-testid="btn-sync-all"
              >
                <RefreshCw className={`w-4 h-4 mr-2 ${syncActive ? "animate-spin" : ""}`} />
                {syncActive ? "Syncing…" : "Sync All"}
              </Button>
            )}
            {!showArchived && (
              <Link
                href="/residents/new"
                className="inline-flex items-center justify-center rounded-md text-sm font-medium ring-offset-background transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50 bg-primary text-primary-foreground hover:bg-primary/90 h-10 px-4 py-2"
                data-testid="btn-add-resident"
              >
                <Plus className="w-4 h-4 mr-2" /> Add Resident
              </Link>
            )}
          </div>
        </div>

        <ResidentSyncProgress
          job={jobProgress}
          unavailable={progressUnavailable}
          starting={isSyncingAll}
          stopping={isStopping}
          onStop={() => void stopSync()}
        />
        {user?.isAdmin && <SyncSessionReport jobId={jobProgress?.id} running={jobProgress?.running} />}

        {/* Operational resident views */}
        <div className="flex gap-1 border-b overflow-x-auto whitespace-nowrap scrollbar-hide pb-px">
          <button
            onClick={() => switchResidentGroup("all")}
            className={`px-4 py-3 min-h-[44px] text-sm font-medium border-b-2 transition-colors ${
              !showArchived && residentGroup === "all"
                ? "border-primary text-primary"
                : "border-transparent text-muted-foreground hover:text-foreground"
            }`}
            data-testid="button-view-all-residents"
          >
            All active profiles
          </button>
          <button
            onClick={() => switchResidentGroup("sync_eligible")}
            className={`px-4 py-3 min-h-[44px] text-sm font-medium border-b-2 transition-colors ${
              !showArchived && residentGroup === "sync_eligible"
                ? "border-primary text-primary"
                : "border-transparent text-muted-foreground hover:text-foreground"
            }`}
            data-testid="button-view-sync-eligible"
          >
            Sync eligible
          </button>
          <button
            onClick={() => switchResidentGroup("unverified_tenants")}
            className={`px-4 py-3 min-h-[44px] text-sm font-medium border-b-2 transition-colors ${
              !showArchived && residentGroup === "unverified_tenants"
                ? "border-primary text-primary"
                : "border-transparent text-muted-foreground hover:text-foreground"
            }`}
          >
            Tenants missing lease date
          </button>
          <button
            onClick={() => switchResidentGroup("new_registrations")}
            className={`px-4 py-3 min-h-[44px] text-sm font-medium border-b-2 transition-colors ${
              !showArchived && residentGroup === "new_registrations"
                ? "border-primary text-primary"
                : "border-transparent text-muted-foreground hover:text-foreground"
            }`}
          >
            Self-registered profiles
          </button>
          <button
            onClick={() => switchTab(true)}
            className={`px-4 py-3 min-h-[44px] text-sm font-medium border-b-2 transition-colors flex items-center gap-1.5 ${
              showArchived
                ? "border-primary text-primary"
                : "border-transparent text-muted-foreground hover:text-foreground"
            }`}
          >
            <Archive className="w-3.5 h-3.5" />
            Archived
            {archivedCount > 0 && (
              <span className="ml-1 rounded-full bg-muted px-1.5 py-0.5 text-xs font-medium">
                {archivedCount}
              </span>
            )}
          </button>
        </div>

        {!showArchived && (
          <div className="space-y-2">
            <div
              className="flex gap-1 overflow-x-auto whitespace-nowrap rounded-lg border bg-muted/30 p-1"
              aria-label="Resident site views"
            >
              <button
                type="button"
                onClick={() => switchSite(null)}
                className={`rounded-md px-4 py-2 text-sm font-medium transition-colors ${
                  selectedSiteSlug === null
                    ? "bg-background text-foreground shadow-sm"
                    : "text-muted-foreground hover:bg-background/60 hover:text-foreground"
                }`}
                data-testid="button-site-tab-all"
              >
                All sites
              </button>
              {activeSites.map((site) => (
                <button
                  key={site.siteSlug}
                  type="button"
                  onClick={() => switchSite(site.siteSlug)}
                  className={`rounded-md px-4 py-2 text-sm font-medium transition-colors ${
                    selectedSiteSlug === site.siteSlug
                      ? "bg-background text-foreground shadow-sm"
                      : "text-muted-foreground hover:bg-background/60 hover:text-foreground"
                  }`}
                  data-testid={`button-site-tab-${site.siteSlug}`}
                >
                  {site.siteName}
                </button>
              ))}
            </div>
            <p className="px-1 text-xs text-muted-foreground" data-testid="text-site-tab-explanation">
              {selectedSite
                ? `${selectedSite.siteName} shows profiles with a linked UniFi user ID at this site. A profile can appear in multiple site tabs; separate profiles may refer to the same person.`
                : "All sites includes profiles without a linked UniFi account. Site tabs include only profiles with a linked UniFi user ID. Counts are profiles, not verified unique people."}
            </p>
          </div>
        )}

        <div className="flex flex-col sm:flex-row sm:flex-wrap gap-3 bg-card p-4 border rounded-lg">
          <div className="relative flex-1">
            <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input
              placeholder="Search by ID, name, email, unit, plate, EZ-tag, PIN…"
              className="pl-9"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              data-testid="input-search-residents"
            />
          </div>
          <Select value={role} onValueChange={setRole}>
            <SelectTrigger className="w-full sm:w-[180px]" data-testid="select-role-filter">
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
          {!showArchived && (
            <Select value={syncStatus} onValueChange={setSyncStatus}>
              <SelectTrigger className="w-full sm:w-[180px]" data-testid="select-sync-filter">
                <SelectValue placeholder="All Sync Status" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Status</SelectItem>
                <SelectItem value="synced">Synced</SelectItem>
                <SelectItem value="pending">Pending</SelectItem>
                <SelectItem value="error">Error</SelectItem>
                <SelectItem value="not_synced">Not Synced</SelectItem>
                {selectedSiteSlug && <SelectItem value="needs_attention">Needs attention</SelectItem>}
              </SelectContent>
            </Select>
          )}
          <Select value={hasFilter} onValueChange={setHasFilter}>
            <SelectTrigger className="w-full sm:w-[200px]" data-testid="select-has-filter">
              <SelectValue placeholder="Any Attributes" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Any Attributes</SelectItem>
              <SelectItem value="has_vehicle">Has Vehicle</SelectItem>
              <SelectItem value="no_vehicle">No Vehicle</SelectItem>
              <SelectItem value="has_ez_tag">Has EZ Tag</SelectItem>
              <SelectItem value="has_toll_tag">Has Toll Tag</SelectItem>
              <SelectItem value="has_credential">Has Credential</SelectItem>
              <SelectItem value="no_credential">No Credential</SelectItem>
            </SelectContent>
          </Select>
          <Select value={residentTypeFilter} onValueChange={setResidentTypeFilter}>
            <SelectTrigger className="w-full sm:w-[160px]" data-testid="select-resident-type-filter">
              <SelectValue placeholder="All Types" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Types</SelectItem>
              <SelectItem value="tenant">Tenants Only</SelectItem>
              <SelectItem value="non_tenant">Non-Tenants</SelectItem>
            </SelectContent>
          </Select>
          {!showArchived && (
            <Select value={syncBatchFilter} onValueChange={setSyncBatchFilter}>
              <SelectTrigger className="w-full sm:w-[230px]" data-testid="select-sync-batch-filter">
                <SelectValue placeholder="All Sync Batches" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Sync Batches</SelectItem>
                <SelectItem value="unassigned">Not assigned to a batch</SelectItem>
                {syncBatches.map((batch) => (
                  <SelectItem key={batch.id} value={batch.id}>
                    {batch.id} ({batch.residentCount})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          {allPolicies && allPolicies.length > 0 && (
            <Popover>
              <PopoverTrigger asChild>
                <Button
                  variant="outline"
                  className="w-full sm:w-auto justify-between gap-2 font-normal"
                  data-testid="btn-policy-filter"
                >
                  <span className="truncate">
                    {policyFilters.size === 0
                      ? "All Policies"
                      : policyFilters.size === 1
                      ? (allPolicies.find((p) => policyFilters.has(p.id))?.name ?? "1 Policy")
                      : `${policyFilters.size} Policies`}
                  </span>
                  <ChevronDown className="w-4 h-4 opacity-50 shrink-0" />
                </Button>
              </PopoverTrigger>
              <PopoverContent className="w-72 p-2" align="start">
                <div className="max-h-64 overflow-y-auto space-y-0.5">
                  {allPolicies.map((policy) => (
                    <label
                      key={policy.id}
                      className="flex items-center gap-2.5 px-2 py-1.5 rounded hover:bg-muted cursor-pointer text-sm"
                    >
                      <Checkbox
                        checked={policyFilters.has(policy.id)}
                        onCheckedChange={(checked) => {
                          setPolicyFilters((prev) => {
                            const next = new Set(prev);
                            if (checked) next.add(policy.id);
                            else next.delete(policy.id);
                            return next;
                          });
                        }}
                      />
                      <span>{policy.name}</span>
                    </label>
                  ))}
                </div>
                {policyFilters.size > 0 && (
                  <div className="mt-2 pt-2 border-t">
                    <Button
                      variant="ghost"
                      size="sm"
                      className="w-full text-xs h-7"
                      onClick={() => setPolicyFilters(new Set())}
                    >
                      Clear selection
                    </Button>
                  </div>
                )}
              </PopoverContent>
            </Popover>
          )}
          <div className="flex items-center gap-1.5 border-l pl-4 ml-1">
            <span className="text-sm text-muted-foreground whitespace-nowrap">Per page:</span>
            {(["25", "50", "100", "500", "1000", "all"] as const).map((size) => (
              <button
                key={size}
                onClick={() => setPageSize(size)}
                data-testid={`btn-page-size-${size}`}
                className={`px-2.5 py-1 text-sm rounded border font-medium transition-colors ${
                  pageSize === size
                    ? "bg-primary text-primary-foreground border-primary"
                    : "bg-background text-foreground border-border hover:bg-muted"
                }`}
              >
                {size === "all" ? "All" : size}
              </button>
            ))}
          </div>
        </div>

        {residentGroup === "new_registrations" && !showArchived && (
          <div className="flex items-center gap-3 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3">
            <ClipboardList className="h-4 w-4 text-amber-700 shrink-0" />
            <p className="flex-1 text-sm font-medium text-amber-900">
              Showing all self-registered profiles, including synced profiles. For submissions awaiting review, use the Pending Registrations workqueue.
            </p>
            <Link href="/pending-registrations" className="text-sm font-medium text-amber-800 underline whitespace-nowrap" data-testid="link-pending-registrations">Pending Registrations</Link>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-amber-700 hover:bg-amber-100 hover:text-amber-900"
              onClick={() => switchResidentGroup("all")}
            >
              <X className="h-3.5 w-3.5 mr-1" /> Clear
            </Button>
          </div>
        )}

        {residentGroup === "unverified_tenants" && !showArchived && (
          <div className="flex items-center gap-3 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3">
            <Shield className="h-4 w-4 text-amber-700 shrink-0" />
            <p className="flex-1 text-sm font-medium text-amber-900">
              These tenants need an approved lease date before they can be synced to UniFi
            </p>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-amber-700 hover:bg-amber-100 hover:text-amber-900"
              onClick={() => switchResidentGroup("all")}
            >
              <X className="h-3.5 w-3.5 mr-1" /> Clear
            </Button>
          </div>
        )}

        {checkedCount > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 bg-primary/5 border border-primary/20 rounded-lg px-4 py-3">
            <span className="text-sm font-semibold">
              {checkedCount} resident{checkedCount !== 1 ? "s" : ""} selected
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="ghost" size="sm" onClick={() => setCheckedIds(new Set())}>
                Clear
              </Button>
              {!showArchived && residentGroup === "sync_eligible" && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setShowBulkAssignPolicies(true)}
                  disabled={!user?.isAdmin || bulkAssignPoliciesMutation.isPending}
                  data-testid="btn-bulk-assign-policies"
                >
                  <Shield className="w-4 h-4 mr-2" />
                  Assign Policies
                </Button>
              )}
              {!showArchived && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setShowBulkRemovePolicies(true)}
                  disabled={!user?.isAdmin || bulkRemovePoliciesMutation.isPending}
                  data-testid="btn-bulk-remove-policies"
                >
                  <Shield className="w-4 h-4 mr-2" />
                  Remove Policies
                </Button>
              )}
              {!showArchived && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setShowBulkAssignGroups(true)}
                  disabled={!user?.isAdmin || bulkAssignGroupsMutation.isPending}
                  data-testid="btn-bulk-assign-groups"
                >
                  <Users className="w-4 h-4 mr-2" />
                  Assign Groups
                </Button>
              )}
              {!showArchived && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={openSyncSelectedPicker}
                  disabled={!user?.isAdmin || isSyncingAll}
                >
                  <RefreshCw className="w-4 h-4 mr-2" />
                  Sync
                </Button>
              )}
              {!showArchived && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setDryRunIds(Array.from(checkedIds))}
                  data-testid="btn-bulk-sync-dry-run"
                >
                  <FlaskConical className="w-4 h-4 mr-2" />
                  Dry run
                </Button>
              )}
              <SyncDryRunDialog residentIds={dryRunIds ?? []} open={dryRunIds !== null} onOpenChange={(o) => { if (!o) setDryRunIds(null); }} />
              <Button
                variant="destructive"
                size="sm"
                onClick={() => setShowBulkDeleteConfirm(true)}
                disabled={bulkDeleteMutation.isPending}
                data-testid="btn-bulk-delete"
              >
                <Trash2 className="w-4 h-4 mr-2" />
                Delete
              </Button>
            </div>
          </div>
        )}

        {showArchived && (
          <div className="flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:border-amber-900/30 dark:bg-amber-900/10 dark:text-amber-300">
            <Archive className="w-4 h-4 shrink-0" />
            <span>
              Archived residents are hidden from the active list and excluded from UniFi sync.
              Restoring a resident returns them to active status.
            </span>
          </div>
        )}

        {!isLoading && (!residentsError || residentResults) && (
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
            <span data-testid="text-filtered-profile-count">
              Showing {pageStart}–{pageEnd} of {totalResidents} profiles (not verified unique people)
            </span>
            {selectedSite && (
              <span data-testid="text-site-status-source">
                Site status, errors, and last sync are stored history—not live console verification.
              </span>
            )}
          </div>
        )}

        {residentsError && residentResults && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50 px-4 py-2 text-sm text-amber-900" role="status" data-testid="status-residents-refresh-error">
            <span>Could not refresh residents. Showing the last loaded results. {residentLoadError?.message}</span>
            <Button variant="outline" size="sm" disabled={residentsFetching} onClick={() => void retryResidents()}>
              <RefreshCw className={`mr-2 h-4 w-4 ${residentsFetching ? "animate-spin" : ""}`} />
              {residentsFetching ? "Retrying…" : "Retry"}
            </Button>
          </div>
        )}

        <div className="bg-card border rounded-lg overflow-hidden">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-[56px]">
                  <div className="flex items-center gap-0.5">
                    <Checkbox
                      checked={allChecked}
                      data-state={someChecked ? "indeterminate" : allChecked ? "checked" : "unchecked"}
                      onCheckedChange={toggleAll}
                      aria-label="Select this page"
                      disabled={isLoading || pageIds.length === 0}
                    />
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <button
                          className="h-4 w-4 flex items-center justify-center rounded hover:bg-muted disabled:opacity-40"
                          disabled={isLoading || totalResidents === 0}
                          aria-label="Selection options"
                        >
                          <ChevronDown className="h-3 w-3" />
                        </button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="start" className="w-48">
                        <DropdownMenuItem onSelect={toggleAll}>
                          This page ({pageIds.length})
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        {[25, 50, 100, 500].map((n) => (
                          totalResidents >= n && (
                            <DropdownMenuItem key={n} onSelect={() => selectN(n)}>
                              Select {n}
                            </DropdownMenuItem>
                          )
                        ))}
                        <DropdownMenuItem onSelect={() => selectN("all")}>
                          Select all ({totalResidents})
                        </DropdownMenuItem>
                        {checkedIds.size > 0 && (
                          <>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem onSelect={() => setCheckedIds(new Set())}>
                              Deselect all
                            </DropdownMenuItem>
                          </>
                        )}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                </TableHead>
                <TableHead>Name</TableHead>
                <TableHead>Role</TableHead>
                <TableHead>
                  {showArchived ? "Archived" : selectedSite ? `${selectedSite.siteName} status` : "Site Status"}
                </TableHead>
                <TableHead className="w-[60px]"></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? (
                Array.from({ length: 5 }).map((_, i) => (
                  <TableRow key={i}>
                    <TableCell><Skeleton className="h-4 w-4" /></TableCell>
                    <TableCell><Skeleton className="h-5 w-32" /><Skeleton className="h-4 w-24 mt-1" /></TableCell>
                    <TableCell><Skeleton className="h-5 w-20" /></TableCell>
                    <TableCell><Skeleton className="h-5 w-24" /></TableCell>
                    <TableCell><Skeleton className="h-8 w-8" /></TableCell>
                  </TableRow>
                ))
              ) : residentsError && !residentResults ? (
                <TableRow>
                  <TableCell colSpan={5} className="h-24 text-center text-destructive" data-testid="status-residents-error">
                    <p>Residents could not be loaded.</p>
                    <p className="mt-1 text-sm">{residentLoadError?.message || "Check your connection and try again."}</p>
                    <Button className="mt-3" variant="outline" size="sm" disabled={residentsFetching} onClick={() => void retryResidents()}>
                      <RefreshCw className={`mr-2 h-4 w-4 ${residentsFetching ? "animate-spin" : ""}`} />
                      {residentsFetching ? "Retrying…" : "Retry loading residents"}
                    </Button>
                  </TableCell>
                </TableRow>
              ) : residents?.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={5} className="h-24 text-center text-muted-foreground">
                    {showArchived ? "No archived residents." : "No residents found."}
                  </TableCell>
                </TableRow>
              ) : (
                paginatedResidents?.map((resident) => {
                  const selectedAccount = selectedSiteSlug
                    ? (resident as typeof resident & { siteAccounts?: SiteAccount[] }).siteAccounts
                        ?.find((account) => account.siteSlug === selectedSiteSlug)
                    : undefined;
                  return (
                    <TableRow
                    key={resident.id}
                    data-testid={`resident-row-${resident.id}`}
                    className={`cursor-pointer transition-colors ${
                      checkedIds.has(resident.id)
                        ? "bg-destructive/5"
                        : selectedId === resident.id
                        ? "bg-muted/60"
                        : showArchived
                        ? "opacity-70 hover:opacity-90 hover:bg-muted/40"
                        : "hover:bg-muted/40"
                    } ${resident.archivedAt ? "opacity-75" : ""}`}
                    onClick={() => setSelectedId(resident.id)}
                  >
                    <TableCell onClick={(e) => e.stopPropagation()}>
                      <Checkbox
                        checked={checkedIds.has(resident.id)}
                        onCheckedChange={() => toggleOne(resident.id)}
                        aria-label={`Select ${resident.firstName} ${resident.lastName}`}
                      />
                    </TableCell>
                    <TableCell>
                      <div className="font-medium flex flex-wrap items-center gap-2">
                        {resident.firstName} {resident.lastName}
                        {isImportedFromUniFi(resident.source) && (
                          <Badge variant="outline" className="text-xs py-0 h-5 bg-blue-50 text-blue-800 border-blue-200" title="Profile origin only; does not identify a gate or verify current access">
                            Imported from UniFi
                          </Badge>
                        )}
                        {resident.residentType === "tenant" && (
                          <Badge className="text-xs py-0 h-5 bg-amber-100 text-amber-700 border border-amber-200 hover:bg-amber-100">
                            Tenant
                          </Badge>
                        )}
                        {resident.residentType === "tenant" && resident.leaseExpiresAt && (() => {
                          const exp = new Date(resident.leaseExpiresAt);
                          const now = new Date();
                          if (exp < now) {
                            return (
                              <Badge variant="outline" className="text-xs py-0 h-5 bg-red-100 text-red-700 border-red-200 hover:bg-red-100">
                                Expired
                              </Badge>
                            );
                          }
                          const soon = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
                          if (exp <= soon) {
                            return (
                              <Badge variant="outline" className="text-xs py-0 h-5 bg-orange-100 text-orange-700 border-orange-200 hover:bg-orange-100">
                                Expiring Soon
                              </Badge>
                            );
                          }
                          return null;
                        })()}
                      </div>
                      {resident.syncBatchId && (
                        <div className="mt-1">
                          <Badge variant="outline" className="h-5 text-[10px] font-mono font-normal">
                            {resident.syncBatchId}
                          </Badge>
                        </div>
                      )}
                      <div className="text-sm text-muted-foreground">
                        {resident.email}
                        {resident.residentType === "tenant" && resident.leaseExpiresAt && (
                          <span className="ml-2 text-xs">
                            · Lease expires{" "}
                            {new Date(resident.leaseExpiresAt).toLocaleDateString(undefined, {
                              month: "short", day: "numeric", year: "numeric",
                            })}
                          </span>
                        )}
                      </div>
                    </TableCell>
                    <TableCell>
                      <Badge variant="secondary" className="capitalize">{resident.role}</Badge>
                    </TableCell>
                    <TableCell>
                      {showArchived ? (
                        <span className="text-xs text-muted-foreground">
                          {resident.archivedAt
                            ? new Date(resident.archivedAt).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })
                            : "—"}
                        </span>
                      ) : selectedSiteSlug ? (
                        selectedAccount ? (
                          <div className="flex max-w-[260px] flex-col items-start gap-1">
                            {(selectedAccount.syncStatus === "not_synced" || selectedAccount.syncStatus === "synced") && !selectedAccount.unifiUserId ? (
                              <NoConnectionBadge account={selectedAccount} residentId={resident.id} />
                            ) : (
                              <Badge
                                variant="outline"
                                className={`${getStatusColor(selectedAccount.syncStatus)} border-none`}
                                title={`${selectedAccount.siteName}: ${selectedAccount.syncStatus.replace(/_/g, " ")} — stored sync history`}
                                data-testid={`status-site-sync-${resident.id}`}
                              >
                                {selectedAccount.siteName}
                                {selectedAccount.syncStatus !== "synced" && ` · ${selectedAccount.syncStatus.replace(/_/g, " ").replace(/^\w/, (character) => character.toUpperCase())}`}
                              </Badge>
                            )}
                            {selectedAccount.syncError && (
                              <p
                                className="max-w-full truncate text-xs text-destructive"
                                title={selectedAccount.syncError}
                                data-testid={`text-site-sync-error-${resident.id}`}
                              >
                                {selectedAccount.syncError}
                              </p>
                            )}
                            <span
                              className="text-xs text-muted-foreground"
                              title="Stored sync history; not live console verification"
                              data-testid={`text-site-last-sync-${resident.id}`}
                            >
                              {selectedAccount.syncedAt
                                ? `Last sync ${new Date(selectedAccount.syncedAt).toLocaleString()}`
                                : "No completed sync recorded"}
                            </span>
                          </div>
                        ) : (
                          <span className="text-xs text-muted-foreground" data-testid={`status-site-sync-${resident.id}`}>
                            Site status unavailable
                          </span>
                        )
                      ) : (
                        <>
                          {resident.siteAccounts && resident.siteAccounts.length > 0 ? (
                            <div className="flex flex-wrap gap-1">
                              {resident.siteAccounts.map((account) => {
                                const status = account.syncStatus === "synced" && !account.unifiUserId
                                  ? "not_synced" : account.syncStatus;
                                if (status === "not_synced" && !account.unifiUserId) {
                                  return <NoConnectionBadge key={account.siteId} account={account} residentId={resident.id} />;
                                }
                                const label = siteStatusLabel(status, account.unifiUserId);
                                return (
                                <Badge
                                  key={account.siteId}
                                  variant="outline"
                                  className={`${getStatusColor(status)} border-none text-xs`}
                                  aria-label={`${account.siteName}: ${label}`}
                                  title={`${account.siteName}: ${label} — stored sync history${account.syncedAt ? `; last sync ${new Date(account.syncedAt).toLocaleString()}` : ""}${account.syncError ? `; ${account.syncError}` : ""}`}
                                  data-testid={`site-flag-${resident.id}-${account.siteSlug}`}
                                >
                                  {account.siteName}
                                  {status === "synced" ? " ✓" : ` · ${label}`}
                                </Badge>
                                );
                              })}
                            </div>
                          ) : resident.syncedSiteNames && resident.syncedSiteNames.length > 0 ? (
                            <div className="flex flex-col gap-0.5">
                              <div className="flex flex-wrap gap-1">
                                {resident.syncedSiteNames.map((site) => (
                                  <Badge key={site} variant="outline" className="bg-green-100 text-green-800 border-green-300 text-xs">{site}</Badge>
                                ))}
                              </div>
                              {resident.erroredSiteNames && resident.erroredSiteNames.length > 0 && (
                                <div className="flex flex-wrap gap-1">
                                  {resident.erroredSiteNames.map((site) => (
                                    <Badge key={site} variant="outline" className="bg-red-100 text-red-800 border-red-300 text-xs">⚠ {site}</Badge>
                                  ))}
                                </div>
                              )}
                            </div>
                          ) : (
                            <div className="flex flex-col gap-0.5">
                              <Badge variant="outline" className={`${getStatusColor(resident.syncStatus)} border-none`}>
                                {resident.syncStatus.replace("_", " ").replace(/^\w/, (c) => c.toUpperCase())}
                              </Badge>
                              {resident.erroredSiteNames && resident.erroredSiteNames.length > 0 && (
                                <div className="flex flex-wrap gap-1">
                                  {resident.erroredSiteNames.map((site) => (
                                    <Badge key={site} variant="outline" className="bg-red-100 text-red-800 border-red-300 text-xs">⚠ {site}</Badge>
                                  ))}
                                </div>
                              )}
                            </div>
                          )}
                          {resident.hasPendingChanges && (
                            <Badge variant="outline" className="bg-amber-100 text-amber-800 border-amber-300 text-xs mt-0.5">
                              changes pending
                            </Badge>
                          )}
                          {resident.syncError && resident.syncStatus === "error" && !resident.erroredSiteNames?.length && (
                            <p className="text-xs text-destructive mt-1 max-w-[150px] truncate" title={resident.syncError}>
                              {resident.syncError}
                            </p>
                          )}
                        </>
                      )}
                    </TableCell>
                    <TableCell onClick={(e) => e.stopPropagation()}>
                      <div className="flex items-center justify-end">
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button variant="ghost" size="icon" data-testid={`btn-actions-${resident.id}`}>
                              <MoreHorizontal className="h-4 w-4" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuItem className="cursor-pointer" onClick={() => setSelectedId(resident.id)}>
                              <Edit className="h-4 w-4 mr-2" /> View & Edit
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              className="cursor-pointer"
                              onClick={(e) => { e.stopPropagation(); void handleToggleTenant(resident.id, resident.residentType === "tenant"); }}
                              disabled={updateMutation.isPending}
                            >
                              <Home className="h-4 w-4 mr-2 text-amber-600" />
                              {resident.residentType === "tenant" ? "Remove Tenant Status" : "Mark as Tenant"}
                            </DropdownMenuItem>
                            {showArchived ? (
                              <DropdownMenuItem
                                className="cursor-pointer text-green-700 focus:bg-green-50 focus:text-green-700 dark:text-green-400 dark:focus:bg-green-900/20"
                                onClick={() => handleRestore(resident.id)}
                                disabled={unarchiveMutation.isPending}
                              >
                                <ArchiveRestore className="h-4 w-4 mr-2" /> Restore
                              </DropdownMenuItem>
                            ) : (
                              <DropdownMenuItem
                                className="cursor-pointer text-amber-700 focus:bg-amber-50 focus:text-amber-700 dark:text-amber-400 dark:focus:bg-amber-900/20"
                                onClick={() => setArchiveId(resident.id)}
                              >
                                <Archive className="h-4 w-4 mr-2" /> Archive
                              </DropdownMenuItem>
                            )}
                            <DropdownMenuSeparator />
                            <DropdownMenuItem
                              className="cursor-pointer text-destructive focus:bg-destructive/10 focus:text-destructive"
                              onClick={() => setDeleteId(resident.id)}
                            >
                              <Trash2 className="h-4 w-4 mr-2" /> Delete
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                    </TableCell>
                    </TableRow>
                  );
                })
              )}
            </TableBody>
          </Table>

          {!isLoading && pageSize !== "all" && totalPages > 1 && (
            <div className="flex items-center justify-center gap-2 border-t px-4 py-3">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                disabled={safeCurrentPage <= 1}
                data-testid="btn-prev-page"
              >
                <ChevronLeft className="h-4 w-4 mr-1" /> Prev
              </Button>
              <span className="text-sm text-muted-foreground">
                Page {safeCurrentPage} of {totalPages}
              </span>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                disabled={safeCurrentPage >= totalPages}
                data-testid="btn-next-page"
              >
                Next <ChevronRight className="h-4 w-4 ml-1" />
              </Button>
            </div>
          )}
        </div>
      </div>

      <ResidentSheet residentId={selectedId} onClose={() => setSelectedId(null)} />

      <AlertDialog open={showExportConfirm} onOpenChange={(open) => !isExporting && setShowExportConfirm(open)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Export sensitive resident data · {exportScope}?</AlertDialogTitle>
            <AlertDialogDescription>
              This CSV contains contact details, vehicle information, PINs, stored credentials, and site account
              identifiers for all {residents?.length ?? 0} residents matching the current filters
              in {exportScope}{selectedSiteSlug ? " (site-linked residents only)" : ""}. It does not use the
              checkbox selection or only the visible page. Store and share the file securely.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isExporting} data-testid="button-cancel-resident-export">
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={(event) => {
                event.preventDefault();
                void handleExport();
              }}
              disabled={isExporting || isLoading || residentsError || !residents?.length}
              data-testid="button-confirm-resident-export"
            >
              <Download className="mr-2 h-4 w-4" />
              {isExporting ? "Preparing CSV…" : `Download ${exportScope} CSV`}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Archive confirmation dialog */}
      <AlertDialog open={!!archiveId} onOpenChange={(open) => !open && setArchiveId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Archive this resident?</AlertDialogTitle>
            <AlertDialogDescription>
              This will suspend their UniFi access and remove them from the active list.
              Their record and history are preserved — you can restore them at any time from the Archived tab.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleArchive}
              className="bg-amber-600 text-white hover:bg-amber-700"
              data-testid="btn-confirm-archive"
            >
              Archive Resident
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Single delete confirmation dialog */}
      <AlertDialog open={!!deleteId} onOpenChange={(open) => !open && setDeleteId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Permanently delete this resident?</AlertDialogTitle>
            <AlertDialogDescription>
              This cannot be undone. All data will be removed and physical access revoked immediately.
              Consider <strong>archiving</strong> instead to preserve the record.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleDelete}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              data-testid="btn-confirm-delete"
            >
              Delete Resident
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={showBulkDeleteConfirm} onOpenChange={(open) => !open && setShowBulkDeleteConfirm(false)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {checkedCount} resident{checkedCount !== 1 ? "s" : ""}?</AlertDialogTitle>
            <AlertDialogDescription>
              This cannot be undone. All selected residents will be permanently deleted and their physical access revoked immediately.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleBulkDelete}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              data-testid="btn-confirm-bulk-delete"
            >
              Delete {checkedCount} resident{checkedCount !== 1 ? "s" : ""}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* ── Bulk assign policies dialog ─────────────────────────────────── */}
      <Dialog
        open={showBulkAssignPolicies}
        onOpenChange={(open) => { if (!open) { setShowBulkAssignPolicies(false); setBulkPolicyIds(new Set()); } }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Assign Policies to {checkedCount} Resident{checkedCount !== 1 ? "s" : ""}</DialogTitle>
            <DialogDescription>
              Select which access policies to add. Residents who already have a policy keep it — nothing is removed.
            </DialogDescription>
          </DialogHeader>
          <div className="max-h-72 overflow-y-auto space-y-0.5 py-1">
            {allPolicies && allPolicies.length > 0 ? allPolicies.map((policy) => (
              <label
                key={policy.id}
                className="flex items-center gap-2.5 px-2 py-1.5 rounded hover:bg-muted cursor-pointer text-sm"
              >
                <Checkbox
                  checked={bulkPolicyIds.has(policy.id)}
                  onCheckedChange={(checked) => {
                    setBulkPolicyIds((prev) => {
                      const next = new Set(prev);
                      if (checked) next.add(policy.id);
                      else next.delete(policy.id);
                      return next;
                    });
                  }}
                />
                <span>{policy.name}</span>
              </label>
            )) : (
              <p className="text-sm text-muted-foreground text-center py-6">No access policies found.</p>
            )}
          </div>
          {bulkPolicyIds.size > 0 && (
            <p className="text-xs text-muted-foreground">{bulkPolicyIds.size} polic{bulkPolicyIds.size !== 1 ? "ies" : "y"} selected</p>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => { setShowBulkAssignPolicies(false); setBulkPolicyIds(new Set()); }}>
              Cancel
            </Button>
            <Button
              onClick={() => void handleBulkAssignPolicies()}
              disabled={bulkPolicyIds.size === 0 || bulkAssignPoliciesMutation.isPending}
            >
              {bulkAssignPoliciesMutation.isPending ? "Assigning…" : `Assign to ${checkedCount} resident${checkedCount !== 1 ? "s" : ""}`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Bulk remove policies dialog ──────────────────────────────────── */}
      <Dialog
        open={showBulkRemovePolicies}
        onOpenChange={(open) => { if (!open) { setShowBulkRemovePolicies(false); setBulkRemovePolicyIds(new Set()); } }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Remove Policies from {checkedCount} Resident{checkedCount !== 1 ? "s" : ""}</DialogTitle>
            <DialogDescription>
              Select which access policies to remove. Only assignments that exist will be affected — others are skipped.
            </DialogDescription>
          </DialogHeader>
          <div className="max-h-72 overflow-y-auto space-y-0.5 py-1">
            {allPolicies && allPolicies.length > 0 ? allPolicies.map((policy) => (
              <label
                key={policy.id}
                className="flex items-center gap-2.5 px-2 py-1.5 rounded hover:bg-muted cursor-pointer text-sm"
              >
                <Checkbox
                  checked={bulkRemovePolicyIds.has(policy.id)}
                  onCheckedChange={(checked) => {
                    setBulkRemovePolicyIds((prev) => {
                      const next = new Set(prev);
                      if (checked) next.add(policy.id);
                      else next.delete(policy.id);
                      return next;
                    });
                  }}
                />
                <span>{policy.name}</span>
              </label>
            )) : (
              <p className="text-sm text-muted-foreground text-center py-6">No access policies found.</p>
            )}
          </div>
          {bulkRemovePolicyIds.size > 0 && (
            <p className="text-xs text-muted-foreground">{bulkRemovePolicyIds.size} polic{bulkRemovePolicyIds.size !== 1 ? "ies" : "y"} selected</p>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => { setShowBulkRemovePolicies(false); setBulkRemovePolicyIds(new Set()); }}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={() => void handleBulkRemovePolicies()}
              disabled={bulkRemovePolicyIds.size === 0 || bulkRemovePoliciesMutation.isPending}
            >
              {bulkRemovePoliciesMutation.isPending ? "Removing…" : `Remove from ${checkedCount} resident${checkedCount !== 1 ? "s" : ""}`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Bulk assign groups dialog ────────────────────────────────────── */}
      <Dialog
        open={showBulkAssignGroups}
        onOpenChange={(open) => { if (!open) { setShowBulkAssignGroups(false); setBulkGroupIds(new Set()); } }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Assign Groups to {checkedCount} Resident{checkedCount !== 1 ? "s" : ""}</DialogTitle>
            <DialogDescription>
              Select which groups to add. Residents already in a group keep their membership — nothing is removed.
            </DialogDescription>
          </DialogHeader>
          <div className="max-h-72 overflow-y-auto space-y-0.5 py-1">
            {allGroups && allGroups.length > 0 ? allGroups.map((group) => (
              <label
                key={group.id}
                className="flex items-center gap-2.5 px-2 py-1.5 rounded hover:bg-muted cursor-pointer text-sm"
              >
                <Checkbox
                  checked={bulkGroupIds.has(group.id)}
                  onCheckedChange={(checked) => {
                    setBulkGroupIds((prev) => {
                      const next = new Set(prev);
                      if (checked) next.add(group.id);
                      else next.delete(group.id);
                      return next;
                    });
                  }}
                />
                <div>
                  <span>{group.name}</span>
                  {group.description && (
                    <span className="ml-1.5 text-xs text-muted-foreground">— {group.description}</span>
                  )}
                </div>
              </label>
            )) : (
              <p className="text-sm text-muted-foreground text-center py-6">
                No groups found. Sync groups from UniFi on the Access Policies page first.
              </p>
            )}
          </div>
          {bulkGroupIds.size > 0 && (
            <p className="text-xs text-muted-foreground">{bulkGroupIds.size} group{bulkGroupIds.size !== 1 ? "s" : ""} selected</p>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => { setShowBulkAssignGroups(false); setBulkGroupIds(new Set()); }}>
              Cancel
            </Button>
            <Button
              onClick={() => void handleBulkAssignGroups()}
              disabled={bulkGroupIds.size === 0 || bulkAssignGroupsMutation.isPending}
            >
              {bulkAssignGroupsMutation.isPending ? "Assigning…" : `Assign to ${checkedCount} resident${checkedCount !== 1 ? "s" : ""}`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Site picker modal ──────────────────────────────────────────── */}
      <Dialog open={showSyncPicker} onOpenChange={setShowSyncPicker}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Choose sync destinations</DialogTitle>
            <DialogDescription>
              {syncMode === "selected"
                ? `Select which UniFi sites to push ${checkedCount} selected resident${checkedCount !== 1 ? "s" : ""} to.`
                : activeSites.length === 1
                ? "Confirm syncing resident data to the configured UniFi site."
                : "Select which UniFi sites to push resident data to."}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-2 py-1">
            {/* "All Sites" toggle — hidden when only one site is configured */}
            {activeSites.length !== 1 && (
              <label className="flex items-center gap-3 p-3 rounded-lg border cursor-pointer hover:bg-muted/50 transition-colors">
                <Checkbox
                  checked={syncAllSites}
                  onCheckedChange={(checked) => {
                    setSyncAllSites(!!checked);
                    if (checked) setSelectedSiteSlugs(new Set());
                  }}
                />
                <div className="flex-1 min-w-0">
                  <div className="text-sm font-semibold">All Sites</div>
                  <div className="text-xs text-muted-foreground">Push to every active UniFi site</div>
                </div>
              </label>
            )}

            {/* Individual site list — shown when "All Sites" is unchecked, or always for single-site */}
            {(!syncAllSites || activeSites.length === 1) && (
              <div className="space-y-1.5 pt-1">
                {activeSites.length === 0 ? (
                  <p className="text-xs text-muted-foreground px-3 py-2">No active sites configured</p>
                ) : (
                  activeSites.map((site) => {
                    const checked = selectedSiteSlugs.has(site.siteSlug);
                    const isSingleSite = activeSites.length === 1;
                    return (
                      <label
                        key={site.siteSlug}
                        className={`flex items-center gap-3 p-3 rounded-lg border transition-colors ${
                          isSingleSite ? "cursor-default" : "cursor-pointer hover:bg-muted/50"
                        }`}
                      >
                        <Checkbox
                          checked={checked}
                          disabled={isSingleSite}
                          onCheckedChange={isSingleSite ? undefined : (c) => {
                            setSelectedSiteSlugs((prev) => {
                              const next = new Set(prev);
                              if (c) next.add(site.siteSlug);
                              else next.delete(site.siteSlug);
                              return next;
                            });
                          }}
                        />
                        <Server className="w-4 h-4 text-muted-foreground shrink-0" />
                        <div className="flex-1 min-w-0">
                          <div className="text-sm font-medium">{site.siteName}</div>
                          <div className="flex flex-wrap gap-x-2 gap-y-0.5 mt-0.5">
                            {!site.tokenConfigured && (
                              <span className="text-xs text-amber-700 dark:text-amber-400">No token configured</span>
                            )}
                            {site.pending > 0 && (
                              <span className="text-xs text-yellow-700 dark:text-yellow-400">{site.pending} pending</span>
                            )}
                            {site.error > 0 && (
                              <span className="text-xs text-destructive">{site.error} error{site.error !== 1 ? "s" : ""}</span>
                            )}
                            {site.tokenConfigured && site.pending === 0 && site.error === 0 && (
                              <span className="text-xs text-muted-foreground">Up to date</span>
                            )}
                          </div>
                        </div>
                      </label>
                    );
                  })
                )}
              </div>
            )}
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setShowSyncPicker(false)}>
              Cancel
            </Button>
            <Button
              onClick={confirmSync}
              disabled={!syncAllSites && selectedSiteSlugs.size === 0}
            >
              <RefreshCw className="w-4 h-4 mr-2" />
              Start Sync
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Layout>
  );
}
