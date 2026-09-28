import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Layout } from "@/components/layout";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { downloadUnifiScanCsv } from "@/lib/unifi-scan-csv";
import { getImportOutcome } from "@/lib/import-outcome";
import { formatImportElapsed, formatTimeSinceUpdate, getImportProgressDisplay } from "@/lib/import-progress";
import { eligibleNameReviewPairs } from "@/lib/import-name-review";
import { clearImportSiteSelection, forImportSite } from "@/lib/import-site-scope";
import { Progress } from "@/components/ui/progress";
import {
  useGetImportPreview,
  useListSites,
  getImportPreview,
  getGetImportPreviewQueryKey,
  useImportResidents,
  useGetImportResidentsProgress,
  getGetImportResidentsProgressQueryKey,
  usePullFromUnifi,
  getListResidentsQueryKey,
  getGetDashboardStatsQueryKey,
  getGetRecentActivityQueryKey,
} from "@workspace/api-client-react";
import type { UnifiImportCandidate, ImportResidentsJob, ImportResidentsResult } from "@workspace/api-client-react";
import {
  Download,
  Loader2,
  RefreshCw,
  CheckCircle,
  AlertTriangle,
  Users,
  ChevronDown,
  ChevronUp,
  ChevronLeft,
  ChevronRight,
  CloudDownload,
  Key,
} from "lucide-react";

interface SelectedUser {
  siteId: number;
  unifiUserId: string;
  firstName: string;
  lastName: string;
  email: string;
  unitNumber: string;
  address: string;
  existingResidentId?: number;
}

const USERS_PER_PAGE = 50;
const handledTerminalImportJobs = new Set<string>();

interface UserRowProps {
  user: UnifiImportCandidate;
  siteId: number;
  siteName: string;
  selected: boolean;
  onToggle: (user: UnifiImportCandidate, checked: boolean) => void;
  unitNumber: string;
  address: string;
  onUnitChange: (siteId: number, unifiUserId: string, val: string) => void;
  onAddressChange: (siteId: number, unifiUserId: string, val: string) => void;
  selectedCandidateId?: number;
  onCandidateSelect: (siteId: number, unifiUserId: string, candidateId?: number) => void;
  locked: boolean;
}

function UserRow({
  user,
  siteId,
  siteName,
  selected,
  onToggle,
  unitNumber,
  address,
  onUnitChange,
  onAddressChange,
  selectedCandidateId,
  onCandidateSelect,
  locked,
}: UserRowProps) {
  const hasGroups = user.groups.length > 0;
  const hasCredentials = user.credentialCount > 0;
  const matchStatus = user.matchStatus ?? (user.alreadyImported ? "linked" : "new");

  const isUnresolvedReview = matchStatus === "review" && !selectedCandidateId;
  const strongMatch = user.matchCandidates?.find(c => c.id === user.matchedResidentId);

  return (
    <div className={`flex items-start gap-3 py-3 border-b last:border-0 ${matchStatus === "linked" && !selected ? "opacity-60 hover:opacity-100 transition-opacity" : ""}`}>
      <Checkbox
        id={`check-${siteId}-${user.unifiUserId}`}
        checked={selected}
        disabled={isUnresolvedReview || locked}
        onCheckedChange={(checked) => onToggle(user, !!checked)}
        className="mt-1 shrink-0"
        aria-label={`Select ${user.firstName} ${user.lastName} from ${siteName}`}
      />
      <div className="flex-1 min-w-0 space-y-2">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="font-medium text-sm">{user.firstName} {user.lastName}</span>
          {user.email && <span className="text-xs text-muted-foreground">{user.email}</span>}

          {matchStatus === "linked" && <Badge variant="secondary" className="text-[10px] font-medium uppercase tracking-wider h-5">Linked{user.existingResidentId ? ` to #${user.existingResidentId}` : ""}</Badge>}
          {matchStatus === "match" && <Badge variant="outline" className="text-[10px] font-medium uppercase tracking-wider h-5 border-blue-200 text-blue-700 bg-blue-50 dark:bg-blue-900/30 dark:border-blue-800 dark:text-blue-300">Verified match{user.matchedResidentId ? ` (${strongMatch?.name ?? `#${user.matchedResidentId}`}${strongMatch?.address ? ` · ${strongMatch.address}` : ""})` : ""}</Badge>}
          {matchStatus === "new" && <Badge variant="outline" className="text-[10px] font-medium uppercase tracking-wider h-5 border-green-200 text-green-700 bg-green-50 dark:bg-green-900/30 dark:border-green-800 dark:text-green-300">New candidate</Badge>}
          {matchStatus === "review" && <Badge variant="outline" className="text-[10px] font-medium uppercase tracking-wider h-5 border-amber-200 text-amber-700 bg-amber-50 dark:bg-amber-900/30 dark:border-amber-800 dark:text-amber-300">Needs Review</Badge>}

          {user.matchReason && <span className="text-xs text-muted-foreground ml-1">· {user.matchReason}</span>}
        </div>

        {/* UniFi data preview */}
        <div className="flex items-center gap-3 flex-wrap">
          {hasGroups && (
            <div className="flex items-center gap-1 flex-wrap">
              {user.groups.map((g) => (
                <Badge key={g} variant="outline" className="text-[10px] h-4 px-1.5 font-normal">
                  {g}
                </Badge>
              ))}
            </div>
          )}
          {hasCredentials && (
            <span className="flex items-center gap-1 text-xs text-muted-foreground">
              <Key className="w-3 h-3" />
              {user.credentialCount} credential{user.credentialCount !== 1 ? "s" : ""}
            </span>
          )}
          {!hasGroups && !hasCredentials && matchStatus !== "linked" && (
            <span className="text-xs text-muted-foreground">No groups or credentials in UniFi</span>
          )}
        </div>

        {matchStatus === "review" && (
          <div className="mt-2 space-y-2 bg-amber-50/50 dark:bg-amber-950/20 p-3 rounded-md border border-amber-100 dark:border-amber-900/50">
            <Label htmlFor={`select-candidate-${siteId}-${user.unifiUserId}`} className="text-xs font-medium text-amber-800 dark:text-amber-300">Select resident to link</Label>
            <Select
              disabled={locked}
              value={selectedCandidateId?.toString() ?? "clear"}
              onValueChange={(val) => {
                if (val === "clear") onCandidateSelect(siteId, user.unifiUserId, undefined);
                else {
                  const parsed = parseInt(val, 10);
                  if (!isNaN(parsed) && parsed > 0) onCandidateSelect(siteId, user.unifiUserId, parsed);
                }
              }}
            >
              <SelectTrigger id={`select-candidate-${siteId}-${user.unifiUserId}`} aria-label={`Select existing resident to link for ${user.firstName} ${user.lastName}`} className="w-full max-w-lg h-9 text-xs bg-background">
                <SelectValue placeholder="Choose an existing profile..." />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="clear">-- Clear selection --</SelectItem>
                {user.matchCandidates?.length ? (
                  user.matchCandidates.map(c => (
                    <SelectItem key={c.id} value={c.id.toString()} disabled={c.archived}>
                      {c.name} {c.email ? `(${c.email})` : ""} {c.address ? `· ${c.address}` : ""}
                      {c.archived ? " (Archived)" : ""}
                    </SelectItem>
                  ))
                ) : (
                  <SelectItem value="none" disabled>No candidates available</SelectItem>
                )}
              </SelectContent>
            </Select>
            {selectedCandidateId && (
              <p className="text-[11px] text-amber-700/90 dark:text-amber-400/90 flex items-center gap-1.5">
                <CheckCircle className="w-3.5 h-3.5" />
                Staff confirmation: This account belongs to the selected resident.
              </p>
            )}
          </div>
        )}

        {selected && (
          <div className="flex gap-2 flex-wrap mt-2">
            <div className="flex-1 min-w-28">
              <Label htmlFor={`unit-${siteId}-${user.unifiUserId}`} className="text-[10px] text-muted-foreground mb-1 block uppercase tracking-wider">Unit # <span className="opacity-60">(optional)</span></Label>
              <Input
                id={`unit-${siteId}-${user.unifiUserId}`}
                value={unitNumber}
                disabled={locked}
                onChange={(e) => onUnitChange(siteId, user.unifiUserId, e.target.value)}
                placeholder="e.g. 101"
                className="h-8 text-xs"
              />
            </div>
            <div className="flex-[2] min-w-40">
              <Label htmlFor={`address-${siteId}-${user.unifiUserId}`} className="text-[10px] text-muted-foreground mb-1 block uppercase tracking-wider">Address <span className="opacity-60">(optional)</span></Label>
              <Input
                id={`address-${siteId}-${user.unifiUserId}`}
                value={address}
                disabled={locked}
                onChange={(e) => onAddressChange(siteId, user.unifiUserId, e.target.value)}
                placeholder="e.g. 123 Preserve Blvd"
                className="h-8 text-xs"
              />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export default function ImportPage() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [selectedSiteId, setSelectedSiteId] = useState<number | undefined>();
  const { data: configuredSites, isLoading: isSitesLoading, error: sitesError } = useListSites();
  const activeSites = configuredSites?.filter(site => site.isActive) ?? [];
  const [expanded, setExpanded] = useState<Record<number, boolean>>({});
  const [sitePages, setSitePages] = useState<Record<number, number>>({});
  const [selected, setSelected] = useState<Map<string, SelectedUser>>(new Map());
  const [unitNumbers, setUnitNumbers] = useState<Record<string, string>>({});
  const [addresses, setAddresses] = useState<Record<string, string>>({});
  const [candidateSelections, setCandidateSelections] = useState<Record<string, number>>({});
  const [nameReviewOpen, setNameReviewOpen] = useState(false);
  const [excludedNamePairs, setExcludedNamePairs] = useState<Set<string>>(new Set());
  const [nameReviewAcknowledged, setNameReviewAcknowledged] = useState(false);
  const [exportSiteId, setExportSiteId] = useState<number | null>(null);
  const [importResult, setImportResult] = useState<ImportResidentsResult | null>(null);
  const [acceptedJob, setAcceptedJob] = useState<ImportResidentsJob | null>(null);
  const [dismissedJobId, setDismissedJobId] = useState<string | null>(null);
  const [pullResult, setPullResult] = useState<{ synced: number; failed: number; errors: string[] } | null>(null);
  const [isStartingRefresh, setIsStartingRefresh] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const initiatedJobId = useRef<string | null>(null);

  const {
    data: progressJob,
    isLoading: isProgressLoading,
    isError: isProgressError,
    error: progressError,
    isFetched: isProgressFetched,
  } = useGetImportResidentsProgress({
    query: {
      queryKey: getGetImportResidentsProgressQueryKey(),
      refetchOnMount: "always",
      refetchInterval: (query) => query.state.data?.status === "running" ? 1_000 : false,
      retry: 2,
    },
  });

  const currentJob = progressJob ?? acceptedJob;
  const displayedJob = currentJob?.id === dismissedJobId ? null : currentJob;
  const isRunningImport = displayedJob?.status === "running";
  const isImportStatusUnknown = (isProgressError && (!progressJob || progressJob.status === "running"))
    || (!!acceptedJob && acceptedJob.status === "running" && isProgressFetched && progressJob === null);
  const importActionsLocked = isProgressLoading || currentJob?.status === "running" || isImportStatusUnknown;
  const progressDisplay = displayedJob ? getImportProgressDisplay(displayedJob) : null;

  useEffect(() => {
    if (!isRunningImport) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [isRunningImport]);

  useEffect(() => {
    if (!progressJob || progressJob.status === "running" || progressJob.id === dismissedJobId) return;

    setImportResult(progressJob.result);
    if (handledTerminalImportJobs.has(progressJob.id)) return;
    handledTerminalImportJobs.add(progressJob.id);

    if (progressJob.profilesCommitted) setSelected(clearImportSiteSelection());
    void queryClient.invalidateQueries({ queryKey: getGetImportPreviewQueryKey() });
    void queryClient.invalidateQueries({ queryKey: getListResidentsQueryKey() });
    void queryClient.invalidateQueries({ queryKey: getGetDashboardStatsQueryKey() });
    void queryClient.invalidateQueries({ queryKey: getGetRecentActivityQueryKey() });

    if (initiatedJobId.current === progressJob.id) {
      toast({
        title: progressJob.status === "failed"
          ? "Import stopped"
          : progressJob.result ? getImportOutcome(progressJob.result).title : "Import complete",
        description: progressJob.message,
        variant: progressJob.status === "failed" || (progressJob.result ? getImportOutcome(progressJob.result).hasErrors : false)
          ? "destructive"
          : "default",
      });
    }
  }, [progressJob, dismissedJobId, queryClient, toast]);

  const { data: cachedSites, isLoading, error, refetch } = useGetImportPreview(
    { siteId: selectedSiteId },
    {
      query: {
        queryKey: getGetImportPreviewQueryKey({ siteId: selectedSiteId }),
        enabled: selectedSiteId !== undefined && !isStartingRefresh,
        refetchInterval: (query) =>
          query.state.data?.some((site) => site.loading) ? 1_500 : false,
      },
    },
  );
  const sites = forImportSite(cachedSites, selectedSiteId);
  const isPreviewLoading = sites?.some((site) => site.loading) ?? false;
  const exportableSites = sites?.filter(site => !site.loading && !site.queued && !site.error && site.users.length > 0) ?? [];
  const handleExport = (siteId?: number) => {
    const exportSites = forImportSite(exportableSites, selectedSiteId)
      .filter(site => siteId === undefined || site.siteId === siteId);
    if (!selectedSiteId || exportSiteId !== selectedSiteId || !exportSites.length) return;
    try {
      const count = downloadUnifiScanCsv(exportSites, `${exportSites[0].siteName}-${selectedSiteId}`);
      toast({
        title: `Exported ${count.toLocaleString()} scanned accounts`,
        description: "Includes controller-provided credential identifiers and plates for all scanned accounts, whether imported or not. Unavailable fields are marked.",
      });
    } catch (error) {
      toast({ title: "Export failed", description: error instanceof Error ? error.message : "Could not export scan results.", variant: "destructive" });
    } finally {
      setExportSiteId(null);
    }
  };

  const { mutate: doImport, isPending: isImporting } = useImportResidents({
    mutation: {
      onSuccess: (data) => {
        setDismissedJobId(null);
        initiatedJobId.current = data.id;
        setAcceptedJob(data);
        queryClient.setQueryData(getGetImportResidentsProgressQueryKey(), data);
        setImportResult(null);
        setPullResult(null);
        toast({
          title: "Import started",
          description: `${data.total.toLocaleString()} selected account${data.total === 1 ? "" : "s"} will be processed in the background.`,
        });
      },
      onError: (err) => {
        void queryClient.invalidateQueries({ queryKey: getGetImportResidentsProgressQueryKey() });
        toast({ title: "Import could not be started", description: err.message, variant: "destructive" });
      },
    },
  });

  const { mutate: doPull, isPending: isPulling } = usePullFromUnifi({
    mutation: {
      onSuccess: (data) => {
        setPullResult(data);
        setImportResult(null);
        void refetch();
        toast({
          title: "Pull from UniFi complete",
          description: `${data.synced} accounts synced${data.failed > 0 ? `, ${data.failed} failed` : ""}`,
          variant: data.failed > 0 ? "destructive" : "default",
        });
      },
      onError: (err) => {
        toast({ title: "Pull from UniFi failed", description: err.message, variant: "destructive" });
      },
    },
  });

  function handleCandidateSelect(siteId: number, unifiUserId: string, candidateId?: number) {
    const key = `${siteId}:${unifiUserId}`;
    setCandidateSelections(prev => {
      if (candidateId === undefined) {
        const next = { ...prev };
        delete next[key];
        return next;
      }
      return { ...prev, [key]: candidateId };
    });

    if (candidateId !== undefined) {
      setSelected(prev => {
        const next = new Map(prev);
        const existing = next.get(key);
        if (existing) {
          next.set(key, { ...existing, existingResidentId: candidateId });
        } else {
          // Auto-select
          const site = sites?.find(s => s.siteId === siteId);
          const user = site?.users.find(u => u.unifiUserId === unifiUserId);
          if (user) {
            next.set(key, {
              siteId,
              unifiUserId: user.unifiUserId,
              firstName: user.firstName,
              lastName: user.lastName,
              email: user.email ?? "",
              unitNumber: unitNumbers[key] ?? "",
              address: addresses[key] ?? "",
              existingResidentId: candidateId
            });
          }
        }
        return next;
      });
    } else {
      setSelected(prev => {
        const next = new Map(prev);
        next.delete(key);
        return next;
      });
    }
  }

  function toggleUser(siteId: number, user: UnifiImportCandidate, checked: boolean) {
    const key = `${siteId}:${user.unifiUserId}`;
    setSelected((prev) => {
      const next = new Map(prev);
      if (checked) {
        next.set(key, {
          siteId,
          unifiUserId: user.unifiUserId,
          firstName: user.firstName,
          lastName: user.lastName,
          email: user.email ?? "",
          unitNumber: unitNumbers[key] ?? "",
          address: addresses[key] ?? "",
          existingResidentId: candidateSelections[key]
        });
      } else {
        next.delete(key);
      }
      return next;
    });
  }

  function toggleAll(siteId: number, users: UnifiImportCandidate[], checked: boolean) {
    setSelected((prev) => {
      const next = new Map(prev);
      for (const u of users) {
        const key = `${siteId}:${u.unifiUserId}`;
        const matchStatus = u.matchStatus ?? (u.alreadyImported ? "linked" : "new");
        const isUnresolvedReview = matchStatus === "review" && !candidateSelections[key];

        if (isUnresolvedReview) continue;

        if (checked) {
          next.set(key, {
            siteId,
            unifiUserId: u.unifiUserId,
            firstName: u.firstName,
            lastName: u.lastName,
            email: u.email ?? "",
            unitNumber: unitNumbers[key] ?? "",
            address: addresses[key] ?? "",
            existingResidentId: candidateSelections[key]
          });
        } else {
          next.delete(key);
        }
      }
      return next;
    });
  }

  function selectVerifiedMatches() {
    if (!selectedSiteId || importActionsLocked || isImporting || isStartingRefresh || isPreviewLoading) return;
    setSelected((previous) => {
      const next = new Map(previous);
      for (const site of sites ?? []) {
        if (site.siteId !== selectedSiteId) continue;
        if (site.loading || site.queued || site.error) continue;
        for (const user of site.users) {
          if (user.matchStatus !== "match" || !user.matchedResidentId) continue;
          const key = `${site.siteId}:${user.unifiUserId}`;
          next.set(key, {
            siteId: site.siteId, unifiUserId: user.unifiUserId,
            firstName: user.firstName, lastName: user.lastName, email: user.email ?? "",
            unitNumber: unitNumbers[key] ?? "", address: addresses[key] ?? "",
          });
        }
      }
      return next;
    });
  }

  const nameReviewPairs = eligibleNameReviewPairs(
    sites ?? [], new Set([...selected.keys(), ...Object.keys(candidateSelections)]));
  const approvedNamePairs = nameReviewPairs.filter(pair => !excludedNamePairs.has(pair.key));

  function confirmNameReview() {
    if (!nameReviewAcknowledged || !approvedNamePairs.length ||
        importActionsLocked || isImporting || isPulling || isStartingRefresh || isPreviewLoading) return;
    // Use the same explicit mapping and selection as the per-row confirmation.
    // Never replace a staff-selected mapping or an existing selected account.
    const choices = approvedNamePairs.filter(pair => !candidateSelections[pair.key] && !selected.has(pair.key));
    setCandidateSelections(previous => {
      const next = { ...previous };
      for (const pair of choices) if (!next[pair.key]) next[pair.key] = pair.resident.id;
      return next;
    });
    setSelected(previous => {
      const next = new Map(previous);
      for (const pair of choices) {
        if (next.has(pair.key)) continue;
        next.set(pair.key, {
          siteId: pair.siteId, unifiUserId: pair.user.unifiUserId,
          firstName: pair.user.firstName, lastName: pair.user.lastName,
          email: pair.user.email ?? "",
          unitNumber: unitNumbers[pair.key] ?? "", address: addresses[pair.key] ?? "",
          existingResidentId: pair.resident.id,
        });
      }
      return next;
    });
    setNameReviewOpen(false);
    setNameReviewAcknowledged(false);
    toast({ title: `${choices.length.toLocaleString()} name-based pairs confirmed`,
      description: "These accounts are selected, not imported. Review the selection and use Import / Update separately." });
  }

  function handleImport() {
    if (!selectedSiteId || importActionsLocked || isImporting || isPulling || isStartingRefresh || isPreviewLoading) return;
    const residents = forImportSite([...selected.values()], selectedSiteId).map((s) => {
      const key = `${s.siteId}:${s.unifiUserId}`;
      return {
        ...s,
        unitNumber: unitNumbers[key] ?? s.unitNumber,
        address: addresses[key] ?? s.address,
      };
    });
    if (!residents.length || residents.length !== selected.size) return;
    doImport({ data: { siteId: selectedSiteId, residents } });
  }

  function changeSite(value: string) {
    if (importActionsLocked || isImporting || isPulling || isStartingRefresh || isPreviewLoading) return;
    const id = Number(value);
    if (!activeSites.some(site => site.id === id)) return;
    if (currentJob?.status === "running") return;
    setDismissedJobId(currentJob?.id ?? null);
    setAcceptedJob(null);
    setSelectedSiteId(id);
    setSelected(clearImportSiteSelection());
    setUnitNumbers({});
    setAddresses({});
    setCandidateSelections({});
    setNameReviewOpen(false);
    setExportSiteId(null);
    setExcludedNamePairs(new Set());
    setNameReviewAcknowledged(false);
    setImportResult(null);
    setPullResult(null);
    setSitePages({});
    setExpanded({});
  }

  async function handleRefresh() {
    if (!selectedSiteId || isStartingRefresh || isPreviewLoading || importActionsLocked || isImporting) return;
    setNameReviewOpen(false);
    setIsStartingRefresh(true);
    setSitePages({});
    setSelected(clearImportSiteSelection());
    setCandidateSelections({});
    try {
      await queryClient.cancelQueries({ queryKey: getGetImportPreviewQueryKey({ siteId: selectedSiteId }) });
      const refreshed = await getImportPreview({ siteId: selectedSiteId, refresh: true });
      queryClient.setQueryData(getGetImportPreviewQueryKey({ siteId: selectedSiteId }), refreshed);
    } catch (err) {
      toast({
        title: "Could not refresh preview",
        description: err instanceof Error ? err.message : String(err),
        variant: "destructive",
      });
    } finally {
      setIsStartingRefresh(false);
    }
  }

  const totalSelected = forImportSite([...selected.values()], selectedSiteId).length;
  const totalAccounts = sites?.reduce((sum, s) => sum + s.users.length, 0) ?? 0;
  const totalLinked = sites?.reduce(
    (sum, s) => sum + s.users.filter((u) => u.matchStatus === "linked" || u.alreadyImported).length,
    0
  ) ?? 0;
  const verifiedMatches = sites?.filter(site => !site.loading && !site.queued && !site.error)
    .flatMap(site => site.users.map(user => ({ siteId: site.siteId, user })))
    .filter(({ user }) => user.matchStatus === "match" && user.matchedResidentId) ?? [];
  const unselectedVerified = verifiedMatches.filter(({ siteId, user }) =>
    !selected.has(`${siteId}:${user.unifiUserId}`)).length;
  const needsReviewCount = sites?.reduce((sum, site) =>
    sum + (!site.loading && !site.queued && !site.error ? site.users.filter(user => user.matchStatus === "review").length : 0), 0) ?? 0;
  const terminalJobFailed = displayedJob?.status === "failed";

  return (
    <Layout>
      <div className="max-w-4xl space-y-8">
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div className="max-w-xl">
            <h1 className="text-3xl font-bold tracking-tight">Import Controller Accounts</h1>
            <p className="text-muted-foreground mt-2 leading-relaxed">
              Pull existing UniFi accounts into ResiSync. Reliable cross-site matches reuse one resident profile; uncertain matches need staff review. New profiles are created only when no identity match is found. Groups and credentials are pulled where available.
            </p>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <div className="min-w-[220px]">
              <Label htmlFor="import-site" className="text-xs mb-1 block">Controller site</Label>
              <Select value={selectedSiteId?.toString() ?? ""} onValueChange={changeSite}
                disabled={isSitesLoading || importActionsLocked || isImporting || isPulling || isStartingRefresh || isPreviewLoading}>
                <SelectTrigger id="import-site" aria-label="Choose controller site" className="bg-background">
                  <SelectValue placeholder="Choose one site…" />
                </SelectTrigger>
                <SelectContent>
                  {activeSites.map(site => <SelectItem key={site.id} value={site.id.toString()}>{site.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <Button
              variant="outline"
              size="sm"
              className="gap-2"
              disabled={!selectedSiteId || exportableSites.length === 0 || isStartingRefresh}
              onClick={() => selectedSiteId && setExportSiteId(selectedSiteId)}
              title="Export every user from completed site scans, including already-imported users"
            >
              <Download className="w-4 h-4" />
              Export Scanned CSV
            </Button>
            {totalLinked > 0 && (
              <Button
                variant="outline"
                size="sm"
                className="gap-2"
                onClick={() => {
        if (selectedSiteId && !importActionsLocked && !isImporting) doPull({ params: { siteId: selectedSiteId } });
                }}
                disabled={!selectedSiteId || isPulling || importActionsLocked || isImporting}
                title="Re-fetch groups and credentials for imported residents on this site only"
              >
                {isPulling ? <Loader2 className="w-4 h-4 animate-spin" /> : <CloudDownload className="w-4 h-4" />}
                Pull from UniFi
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              className="gap-2 bg-primary/5 hover:bg-primary/10 border-primary/20 text-primary"
              onClick={() => void handleRefresh()}
              disabled={!selectedSiteId || isLoading || isStartingRefresh || isPreviewLoading || importActionsLocked || isImporting || isPulling}
              title={isPreviewLoading ? "A UniFi inventory scan is already running" : "Load only the selected site's UniFi inventory"}
            >
              {isStartingRefresh || isPreviewLoading
                ? <Loader2 className="w-4 h-4 animate-spin" />
                : <RefreshCw className="w-4 h-4" />}
              {isStartingRefresh || isPreviewLoading ? "Scanning…" : "Scan / Load Selected Site"}
            </Button>
          </div>
        </div>
        {sitesError && <p role="alert" className="text-sm text-destructive">Could not load configured sites: {sitesError.message}</p>}
        {!isSitesLoading && !sitesError && activeSites.length === 0 &&
          <p className="text-sm text-muted-foreground">No active controller sites are configured.</p>}

        {/* Result banners */}
        {isRunningImport && !isImportStatusUnknown && displayedJob && progressDisplay && (
          <Card className="shadow-sm border-primary/30 bg-primary/5" data-testid="status-import-progress">
            <CardContent className="pt-5 pb-5">
              <div className="flex items-start gap-3">
                <Loader2 className="w-5 h-5 mt-0.5 shrink-0 animate-spin text-primary" />
                <div className="flex-1 min-w-0 space-y-4">
                  <div className="flex items-start justify-between gap-4 flex-wrap">
                    <div>
                      <p className="font-semibold text-base" data-testid="text-import-phase">{progressDisplay.label}</p>
                      <p className="text-sm text-muted-foreground mt-1" data-testid="text-import-message">{displayedJob.message}</p>
                    </div>
                    <Badge variant="secondary" className="tabular-nums">
                      {progressDisplay.count}
                    </Badge>
                  </div>
                  <Progress
                    value={progressDisplay.percent}
                    aria-label={`${progressDisplay.label}: ${progressDisplay.count}`}
                    data-testid="progress-import-stage"
                  />
                  <div className="grid gap-2 text-xs text-muted-foreground sm:grid-cols-3">
                    <span data-testid="text-import-selected"><strong className="text-foreground">{displayedJob.total.toLocaleString()}</strong> selected</span>
                    <span data-testid="text-import-processed"><strong className="text-foreground">{displayedJob.processed.toLocaleString()}</strong> profiles examined</span>
                    <span data-testid="text-import-elapsed"><strong className="text-foreground">{formatImportElapsed(displayedJob.startedAt, now)}</strong> elapsed</span>
                  </div>
                  <div className="border-t border-primary/10 pt-3 space-y-1">
                    <p className="text-xs font-medium" data-testid="text-import-commit-status">{progressDisplay.detail}</p>
                    {displayedJob.currentSite && (
                      <p className="text-xs text-muted-foreground" data-testid="text-import-current-site">
                        Current site: {displayedJob.currentSite}
                      </p>
                    )}
                    <p className="text-xs text-muted-foreground" data-testid="text-import-last-progress">
                      {formatTimeSinceUpdate(displayedJob.updatedAt, now) ?? "The server did not provide a valid last-progress time."}
                    </p>
                  </div>
                </div>
              </div>
            </CardContent>
          </Card>
        )}

        {isImportStatusUnknown && (
          <Card className="shadow-sm border-amber-300 bg-amber-50 dark:bg-amber-950/20 dark:border-amber-900" data-testid="status-import-unknown">
            <CardContent className="pt-4 pb-4 text-amber-900 dark:text-amber-300 flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 mt-0.5 shrink-0" />
              <div>
                <p className="font-semibold">Import status is temporarily unavailable</p>
                <p className="text-sm mt-1">
                  {progressError instanceof Error ? progressError.message : "The server no longer recognizes the accepted job, possibly after a restart."}
                  {" "}ResiSync will not label it failed or start a duplicate while its outcome is unknown. Refresh this page after the service is available.
                </p>
              </div>
            </CardContent>
          </Card>
        )}

        {displayedJob?.status === "failed" && !displayedJob.result && (
          <Card className="shadow-sm border-red-200 bg-red-50 text-red-900 dark:bg-red-950/20 dark:border-red-900 dark:text-red-300" data-testid="status-import-failed">
            <CardContent className="pt-4 pb-4 flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 mt-0.5 shrink-0" />
              <div>
                <p className="font-semibold">Background import stopped</p>
                <p className="text-sm mt-1">{displayedJob.message}</p>
                <p className="text-xs mt-2 opacity-80">
                  {displayedJob.profilesCommitted
                    ? "Profile changes were committed before the background job stopped; review the message before retrying enrichment."
                    : "Profile changes were not reported as committed. Your selection has been preserved."}
                </p>
              </div>
            </CardContent>
          </Card>
        )}

        {displayedJob?.status === "completed" && !displayedJob.result && (
          <Card className="shadow-sm border-green-200 bg-green-50 text-green-900 dark:bg-green-950/20 dark:border-green-900 dark:text-green-300" data-testid="status-import-completed">
            <CardContent className="pt-4 pb-4 flex items-start gap-3">
              <CheckCircle className="w-5 h-5 mt-0.5 shrink-0" />
              <div>
                <p className="font-semibold">Background import complete</p>
                <p className="text-sm mt-1">{displayedJob.message}</p>
              </div>
            </CardContent>
          </Card>
        )}

        {importResult && (
          <Card className={`shadow-sm ${terminalJobFailed || getImportOutcome(importResult).hasErrors ? "border-red-200 bg-red-50 text-red-900 dark:bg-red-950/20 dark:border-red-900 dark:text-red-300" : "border-green-200 bg-green-50 text-green-900 dark:bg-green-950/20 dark:border-green-900 dark:text-green-300"}`}>
            <CardContent className="pt-4 pb-4">
              <div className="flex items-start gap-3">
                {terminalJobFailed || getImportOutcome(importResult).hasErrors
                  ? <AlertTriangle className="w-5 h-5 mt-0.5 shrink-0" />
                  : <CheckCircle className="w-5 h-5 mt-0.5 shrink-0 text-green-600 dark:text-green-500" />}
                <div className="flex-1 min-w-0">
                  <p className="font-semibold text-base">{terminalJobFailed && !getImportOutcome(importResult).hasErrors ? "Background import stopped" : getImportOutcome(importResult).title}</p>

                  <div className="flex flex-wrap gap-x-6 gap-y-2 mt-2 text-sm">
                    {importResult.imported > 0 && <span><strong>{importResult.imported}</strong> new profiles created</span>}
                    {importResult.linked > 0 && <span><strong>{importResult.linked}</strong> accounts newly linked</span>}
                    {importResult.updated > 0 && <span><strong>{importResult.updated}</strong> linked accounts updated</span>}
                    {importResult.needsReview > 0 && <span><strong>{importResult.needsReview}</strong> left for review</span>}
                    {importResult.skipped > 0 && <span><strong>{importResult.skipped}</strong> skipped</span>}
                  </div>

                  <p className="text-xs mt-3 opacity-80">
                    {terminalJobFailed
                      ? displayedJob?.message
                      : getImportOutcome(importResult).failed
                        ? getImportOutcome(importResult).description
                        : "Check the results and warnings below for any records left unchanged or incomplete controller details."}
                  </p>

                  {importResult.warnings?.length > 0 && (
                    <div className="mt-3 p-3 bg-amber-100/50 dark:bg-amber-900/20 rounded border border-amber-200/50 dark:border-amber-800/50">
                      <p className="font-semibold text-amber-800 dark:text-amber-300 text-xs mb-1">Warnings (existing details preserved or controller details incomplete):</p>
                      <ul className="space-y-1 text-amber-700 dark:text-amber-400 text-xs">
                        {importResult.warnings.map((w, i) => <li key={i} className="flex gap-1.5"><AlertTriangle className="w-3.5 h-3.5 shrink-0" /> <span>{w}</span></li>)}
                      </ul>
                    </div>
                  )}
                  {importResult.errors?.length > 0 && (
                    <div className="mt-3 p-3 bg-red-100/50 dark:bg-red-900/20 rounded border border-red-200/50 dark:border-red-800/50">
                      <p className="font-semibold text-red-800 dark:text-red-300 text-xs mb-1">Errors:</p>
                      <ul className="space-y-1 text-red-700 dark:text-red-400 text-xs">
                        {importResult.errors.map((e, i) => <li key={i} className="flex gap-1.5"><AlertTriangle className="w-3.5 h-3.5 shrink-0" /> <span className="min-w-0 break-words [overflow-wrap:anywhere]">{e}</span></li>)}
                      </ul>
                    </div>
                  )}
                </div>
              </div>
            </CardContent>
          </Card>
        )}

        {pullResult && (
          <Card className={`shadow-sm ${pullResult.failed > 0 ? "border-amber-200 bg-amber-50 dark:bg-amber-950/20 dark:border-amber-900" : "border-green-200 bg-green-50 dark:bg-green-950/20 dark:border-green-900"}`}>
            <CardContent className="pt-4 pb-4">
              <div className={`flex items-start gap-3 ${pullResult.failed > 0 ? "text-amber-800 dark:text-amber-300" : "text-green-800 dark:text-green-300"}`}>
                {pullResult.failed > 0
                  ? <AlertTriangle className="w-5 h-5 mt-0.5 shrink-0" />
                  : <CheckCircle className="w-5 h-5 mt-0.5 shrink-0" />
                }
                <div className="flex-1">
                  <p className="font-semibold text-base">Pull from UniFi complete</p>
                  <p className="mt-1 text-sm">
                    {pullResult.synced} account{pullResult.synced !== 1 ? "s" : ""} synced
                    {pullResult.failed > 0 ? `, ${pullResult.failed} failed` : ""}.
                  </p>
                  <p className="text-xs mt-2 opacity-80">Groups and credentials updated from UniFi.</p>
                  {pullResult.errors.length > 0 && (
                    <div className="mt-3 p-3 bg-red-100/50 dark:bg-red-900/20 rounded border border-red-200/50 dark:border-red-800/50">
                      <ul className="space-y-1 text-red-700 dark:text-red-400 text-xs">
                        {pullResult.errors.slice(0, 5).map((e, i) => <li key={i} className="flex gap-1.5"><AlertTriangle className="w-3.5 h-3.5 shrink-0" /> <span>{e}</span></li>)}
                        {pullResult.errors.length > 5 && <li className="pl-5 italic opacity-80">…and {pullResult.errors.length - 5} more errors</li>}
                      </ul>
                    </div>
                  )}
                </div>
              </div>
            </CardContent>
          </Card>
        )}

        {selectedSiteId === undefined ? (
          <Card className="shadow-sm"><CardContent className="py-8 text-sm text-muted-foreground">
            Choose one active site, then click Scan / Load Selected Site. Opening this page does not contact UniFi.
          </CardContent></Card>
        ) : isLoading ? (
          <Card>
            <CardContent className="flex items-center gap-3 py-12 justify-center text-muted-foreground">
              <Loader2 className="w-6 h-6 animate-spin text-primary/50" />
              <span className="text-sm font-medium">Checking for previous scan results…</span>
            </CardContent>
          </Card>
        ) : error ? (
          <Card className="border-red-200 shadow-sm">
            <CardContent className="py-6 text-sm text-red-600 break-words flex items-center gap-3">
              <AlertTriangle className="w-5 h-5 shrink-0" />
              Failed to fetch import preview: {error.message}
            </CardContent>
          </Card>
        ) : (
          <div className="space-y-6">
            {!sites?.length ? (
              <Card className="shadow-sm">
                <CardHeader>
                  <CardTitle className="text-lg">Not scanned yet</CardTitle>
                  <CardDescription className="text-base mt-2">
                    No scan results are available for this site. Click Scan / Load Selected Site to read its users.
                    Opening this page does not contact UniFi.
                  </CardDescription>
                </CardHeader>
              </Card>
            ) : !isPreviewLoading && (
              <div className="flex items-center gap-2 text-sm text-muted-foreground bg-muted/30 p-3 rounded-lg border border-border/50">
                <Users className="w-4 h-4 text-primary/60 shrink-0" />
                Showing the last scan results for this site. Click Scan / Load Selected Site to check for changes in UniFi.
                Results are kept until the server restarts.
              </div>
            )}

              {sites?.length ? (
               <div className="flex items-center justify-between gap-3 flex-wrap rounded-lg border bg-blue-50/60 dark:bg-blue-950/20 p-3">
                <div className="text-sm">
                  <strong>{verifiedMatches.length.toLocaleString()}</strong> verified, not-yet-linked account matches on this site
                  {" · "}<strong>{needsReviewCount.toLocaleString()}</strong> need review
                   <p className="text-xs text-muted-foreground">
                     Name-only accounts are not matched automatically. {nameReviewPairs.length.toLocaleString()} eligible for bulk staff confirmation;
                     {" "}{Math.max(0, needsReviewCount - nameReviewPairs.length).toLocaleString()} remain for individual review or are already selected.
                     Failed or incomplete scans are excluded; selection covers every page of this site's completed scan.
                   </p>
                </div>
                 <div className="flex gap-2 flex-wrap">
                   <Button variant="outline" disabled={!unselectedVerified || importActionsLocked || isImporting || isStartingRefresh || isPreviewLoading}
                     onClick={selectVerifiedMatches}>Select all {unselectedVerified.toLocaleString()} remaining verified matches</Button>
                   <Button variant="outline" data-testid="button-review-name-matches"
                     disabled={!nameReviewPairs.length || importActionsLocked || isImporting || isPulling || isStartingRefresh || isPreviewLoading}
                     onClick={() => {
                       setExcludedNamePairs(new Set());
                       setNameReviewAcknowledged(false);
                       setNameReviewOpen(true);
                     }}>Review name-based matches ({nameReviewPairs.length.toLocaleString()})</Button>
                 </div>
              </div>
            ) : null}

            {totalSelected > 0 && (
              <div className="sticky top-4 z-20 transition-all duration-200">
                <Card className="border-primary/50 bg-card/95 backdrop-blur-sm shadow-lg ring-1 ring-primary/10">
                  <CardContent className="py-3 px-4 flex items-center justify-between gap-4 flex-wrap">
                    <div className="text-sm flex-1 min-w-[200px]">
                      <span className="font-semibold text-base">{totalSelected.toLocaleString()} of {totalAccounts.toLocaleString()} controller accounts selected</span>
                      <p className="text-muted-foreground text-xs mt-0.5">
                          Selection spans all pages. Identity and ownership are rechecked during import; name-based review accounts require staff confirmation.
                      </p>
                    </div>
                    <Button onClick={handleImport} disabled={isImporting || importActionsLocked || isPulling || isStartingRefresh || isPreviewLoading} className="gap-2 shrink-0 shadow-sm" data-testid="button-import-residents">
                      {isImporting
                        ? <><Loader2 className="w-4 h-4 animate-spin" /> Processing…</>
                        : <><Download className="w-4 h-4" /> Import / Update {totalSelected.toLocaleString()} account{totalSelected !== 1 ? "s" : ""}</>
                      }
                    </Button>
                  </CardContent>
                </Card>
              </div>
            )}

            <div className="space-y-4">
              {sites?.map((site) => {
                const isExpanded = expanded[site.siteId] !== false;

                const actionableUsers = site.users.filter(u => {
                  const matchStatus = u.matchStatus ?? (u.alreadyImported ? "linked" : "new");
                  const key = `${site.siteId}:${u.unifiUserId}`;
                  return !(matchStatus === "review" && !candidateSelections[key]);
                });

                const siteSelected = site.users.filter((u) => selected.has(`${site.siteId}:${u.unifiUserId}`)).length;
                const allChecked = actionableUsers.length > 0 && siteSelected >= actionableUsers.length;

                const pageCount = Math.max(1, Math.ceil(site.users.length / USERS_PER_PAGE));
                const page = Math.min(sitePages[site.siteId] ?? 0, pageCount - 1);
                const firstRow = page * USERS_PER_PAGE;
                const visibleUsers = site.users.slice(firstRow, firstRow + USERS_PER_PAGE);

                return (
                  <Card key={site.siteId} className="shadow-sm overflow-hidden">
                    <CardHeader className="pb-3 bg-muted/10 border-b border-border/50">
                      <div className="flex items-center justify-between gap-4 flex-wrap">
                        <div className="flex-1 min-w-[200px]">
                          <CardTitle className="flex items-center gap-2 text-lg">
                            {site.siteName}
                            {site.error && (
                              <Badge variant="destructive" className="text-xs font-normal">Error</Badge>
                            )}
                            {site.loading && (
                              <Badge variant="secondary" className="text-xs font-normal gap-1.5 border-primary/20 bg-primary/5 text-primary">
                                <Loader2 className="w-3 h-3 animate-spin" />
                                {site.queued ? "Queued" : "Scanning"}
                              </Badge>
                            )}
                          </CardTitle>
                          <CardDescription className="mt-1 text-sm break-words">
                            {site.queued
                              ? "Waiting for the preceding site to finish…"
                              : site.loading
                              ? `${site.progressCount} accounts scanned so far…`
                              : site.error
                              ? site.error
                              : `${site.users.length} controller accounts found`}
                          </CardDescription>
                        </div>
                        <div className="flex items-center gap-2 flex-wrap shrink-0">
                          <Button
                            size="sm"
                            variant="outline"
                            className="text-xs h-8 gap-1.5 bg-background"
                            disabled={isStartingRefresh || site.loading || site.queued || !!site.error || site.users.length === 0}
                            onClick={() => setExportSiteId(site.siteId)}
                            title={`Export scanned users from ${site.siteName}`}
                          >
                            <Download className="w-3.5 h-3.5" />
                            Export
                          </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              className="text-xs h-8 gap-1.5 bg-background"
                              disabled={isStartingRefresh || isPreviewLoading || isImporting || isPulling || importActionsLocked}
                              title={isPreviewLoading ? "Wait for the current scan to finish before refreshing" : `Refresh ${site.siteName} only`}
                              aria-label={`Refresh ${site.siteName}`}
                              onClick={() => void handleRefresh()}
                            >
                              <RefreshCw className={`w-3.5 h-3.5 ${site.loading && !site.queued ? "animate-spin" : ""}`} />
                              Refresh
                            </Button>
                          {!site.loading && actionableUsers.length > 0 && (
                            <Button
                              size="sm"
                              variant={allChecked ? "secondary" : "default"}
                              className="text-xs h-8 px-4"
                              disabled={importActionsLocked || isImporting}
                              onClick={() => toggleAll(site.siteId, site.users, !allChecked)}
                            >
                              {allChecked ? "Deselect Actionable" : "Select Actionable"}
                            </Button>
                          )}
                          <Button
                            size="icon"
                            variant="ghost"
                            className="h-8 w-8 ml-1"
                            aria-label={`${isExpanded ? "Collapse" : "Expand"} ${site.siteName}`}
                            aria-expanded={isExpanded}
                            onClick={() => setExpanded((p) => ({ ...p, [site.siteId]: p[site.siteId] === false }))}
                          >
                            {isExpanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                          </Button>
                        </div>
                      </div>
                    </CardHeader>
                    {isExpanded && !site.error && site.users.length > 0 && (
                      <CardContent className="p-0">
                        <div className="flex items-center justify-between gap-3 border-b border-border bg-muted/5 px-4 py-2">
                          <span className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground/80">Controller Accounts</span>
                          <div className="flex items-center gap-3">
                            <span className="text-xs tabular-nums text-muted-foreground font-medium" aria-live="polite">
                              {firstRow + 1}–{Math.min(firstRow + USERS_PER_PAGE, site.users.length)} of {site.users.length.toLocaleString()}
                            </span>
                            {pageCount > 1 && (
                              <nav className="flex items-center gap-1" aria-label={`${site.siteName} user pages`}>
                                <Button
                                  size="icon"
                                  variant="outline"
                                  className="h-7 w-7 rounded-md bg-background disabled:opacity-30"
                                  disabled={page === 0}
                                  aria-label={`Previous page for ${site.siteName}`}
                                  title="Previous 50 users"
                                  onClick={() => setSitePages(p => ({ ...p, [site.siteId]: page - 1 }))}
                                ><ChevronLeft className="h-3.5 w-3.5" /></Button>
                                <Button
                                  size="icon"
                                  variant="outline"
                                  className="h-7 w-7 rounded-md bg-background disabled:opacity-30"
                                  disabled={page + 1 >= pageCount}
                                  aria-label={`Next page for ${site.siteName}`}
                                  title="Next 50 users"
                                  onClick={() => setSitePages(p => ({ ...p, [site.siteId]: page + 1 }))}
                                ><ChevronRight className="h-3.5 w-3.5" /></Button>
                              </nav>
                            )}
                          </div>
                        </div>
                        <div className="px-4">
                          {visibleUsers.map((user) => (
                            <UserRow
                              key={user.unifiUserId}
                              user={user}
                              siteId={site.siteId}
                              siteName={site.siteName}
                              selected={selected.has(`${site.siteId}:${user.unifiUserId}`)}
                              onToggle={(u, checked) => toggleUser(site.siteId, u, checked)}
                              unitNumber={unitNumbers[`${site.siteId}:${user.unifiUserId}`] ?? ""}
                              address={addresses[`${site.siteId}:${user.unifiUserId}`] ?? ""}
                              onUnitChange={(sId, id, val) => setUnitNumbers((p) => ({ ...p, [`${sId}:${id}`]: val }))}
                              onAddressChange={(sId, id, val) => setAddresses((p) => ({ ...p, [`${sId}:${id}`]: val }))}
                              selectedCandidateId={candidateSelections[`${site.siteId}:${user.unifiUserId}`]}
                              onCandidateSelect={handleCandidateSelect}
                              locked={importActionsLocked || isImporting}
                            />
                          ))}
                        </div>
                      </CardContent>
                    )}
                    {isExpanded && site.loading && (
                      <CardContent className="pt-6 pb-8 text-sm text-muted-foreground flex flex-col items-center justify-center gap-3">
                        <Loader2 className="w-5 h-5 animate-spin text-primary/50" />
                        <span className="text-center max-w-md leading-relaxed">
                        {site.queued
                          ? "Waiting for this site's scan to start."
                          : "Reading the full UniFi inventory in small batches. You can safely leave this page and return while it runs."}
                        </span>
                      </CardContent>
                    )}
                    {isExpanded && !site.loading && !site.error && site.users.length === 0 && (
                      <CardContent className="pt-8 pb-8 text-sm text-muted-foreground flex justify-center">
                        No accounts found on this site.
                      </CardContent>
                    )}
                  </Card>
                );
              })}
            </div>
          </div>
        )}
        <Dialog open={nameReviewOpen} onOpenChange={setNameReviewOpen}>
          <DialogContent className="max-w-3xl" data-testid="dialog-review-name-matches">
            <DialogHeader>
              <DialogTitle>Confirm name-based account links</DialogTitle>
              <DialogDescription>
                Names are not verified unique IDs. Linking attaches controller access credentials to the selected resident profiles.
                Review each proposed account → resident pair below and exclude any you cannot confirm. Nothing is imported until you use the separate Import / Update action.
              </DialogDescription>
            </DialogHeader>
            <p className="text-sm font-medium" data-testid="text-name-review-count">
              {approvedNamePairs.length.toLocaleString()} of {nameReviewPairs.length.toLocaleString()} proposed pairs selected
            </p>
            <div className="max-h-[45vh] overflow-y-auto rounded-md border divide-y" role="list" aria-label="Proposed account to resident links">
              {nameReviewPairs.map(pair => (
                <div key={pair.key} role="listitem" className="flex items-start gap-3 p-3 text-sm">
                  <Checkbox
                    id={`name-pair-${pair.key}`}
                    data-testid={`checkbox-name-pair-${pair.key}`}
                    checked={!excludedNamePairs.has(pair.key)}
                    onCheckedChange={(checked) => setExcludedNamePairs(previous => {
                      const next = new Set(previous);
                      if (checked === true) next.delete(pair.key);
                      else next.add(pair.key);
                      return next;
                    })}
                  />
                  <label htmlFor={`name-pair-${pair.key}`} className="cursor-pointer min-w-0">
                    <span className="font-medium">{pair.siteName}: {pair.user.firstName} {pair.user.lastName}</span>
                    <span className="text-muted-foreground"> (account {pair.user.unifiUserId}) → </span>
                    <span className="font-medium">{pair.resident.name} (profile #{pair.resident.id})</span>
                    {pair.resident.address && <span className="text-muted-foreground"> · {pair.resident.address}</span>}
                  </label>
                </div>
              ))}
              {!nameReviewPairs.length && <p className="p-4 text-sm text-muted-foreground">No eligible pairs remain. Close and review the current scan.</p>}
            </div>
            <div className="flex items-start gap-2">
              <Checkbox id="acknowledge-name-links" data-testid="checkbox-acknowledge-name-links"
                checked={nameReviewAcknowledged} onCheckedChange={checked => setNameReviewAcknowledged(checked === true)} />
              <Label htmlFor="acknowledge-name-links" className="text-sm leading-snug cursor-pointer">
                I reviewed these proposed account-to-resident pairs and approve linking the selected accounts and their access credentials to these profiles.
              </Label>
            </div>
            <DialogFooter>
              <Button variant="outline" data-testid="button-cancel-name-review" onClick={() => setNameReviewOpen(false)}>Cancel</Button>
              <Button data-testid="button-confirm-name-selections" onClick={confirmNameReview}
                disabled={!nameReviewAcknowledged || !approvedNamePairs.length || importActionsLocked || isImporting || isPulling || isStartingRefresh || isPreviewLoading}>
                Confirm {approvedNamePairs.length.toLocaleString()} selections
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
        <Dialog open={exportSiteId !== null} onOpenChange={open => { if (!open) setExportSiteId(null); }}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Export controller accounts?</DialogTitle>
              <DialogDescription>
                The CSV includes names, email addresses, controller account IDs, NFC tokens, PIN tokens, Touch Pass IDs and active/inactive plate numbers where UniFi provides them. Unavailable fields are marked, not assumed empty. PIN tokens may be hashes and are not guaranteed usable plaintext PINs. It includes accounts not chosen for import. This file is sensitive; keep it secure.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" onClick={() => setExportSiteId(null)}>Cancel</Button>
              <Button disabled={exportSiteId !== selectedSiteId || !exportableSites.length} onClick={() => handleExport(exportSiteId ?? undefined)}>Download selected site CSV</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    </Layout>
  );
}
