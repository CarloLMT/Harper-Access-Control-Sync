import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Layout } from "@/components/layout";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { downloadUnifiScanCsv } from "@/lib/unifi-scan-csv";
import { getImportOutcome } from "@/lib/import-outcome";
import {
  useGetImportPreview,
  getImportPreview,
  getGetImportPreviewQueryKey,
  useImportResidents,
  usePullFromUnifi,
  getListResidentsQueryKey,
  getGetDashboardStatsQueryKey,
  getGetRecentActivityQueryKey,
} from "@workspace/api-client-react";
import type { UnifiImportCandidate, ImportResidentsResult } from "@workspace/api-client-react";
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
  onCandidateSelect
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
        disabled={isUnresolvedReview}
        onCheckedChange={(checked) => onToggle(user, !!checked)}
        className="mt-1 shrink-0"
        aria-label={`Select ${user.firstName} ${user.lastName} from ${siteName}`}
      />
      <div className="flex-1 min-w-0 space-y-2">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="font-medium text-sm">{user.firstName} {user.lastName}</span>
          {user.email && <span className="text-xs text-muted-foreground">{user.email}</span>}

          {matchStatus === "linked" && <Badge variant="secondary" className="text-[10px] font-medium uppercase tracking-wider h-5">Linked{user.existingResidentId ? ` to #${user.existingResidentId}` : ""}</Badge>}
          {matchStatus === "match" && <Badge variant="outline" className="text-[10px] font-medium uppercase tracking-wider h-5 border-blue-200 text-blue-700 bg-blue-50 dark:bg-blue-900/30 dark:border-blue-800 dark:text-blue-300">Strong Match{user.matchedResidentId ? ` (${strongMatch?.name ?? `#${user.matchedResidentId}`}${strongMatch?.address ? ` · ${strongMatch.address}` : ""})` : ""}</Badge>}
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
  const [expanded, setExpanded] = useState<Record<number, boolean>>({});
  const [sitePages, setSitePages] = useState<Record<number, number>>({});
  const [selected, setSelected] = useState<Map<string, SelectedUser>>(new Map());
  const [unitNumbers, setUnitNumbers] = useState<Record<string, string>>({});
  const [addresses, setAddresses] = useState<Record<string, string>>({});
  const [candidateSelections, setCandidateSelections] = useState<Record<string, number>>({});
  const [importResult, setImportResult] = useState<ImportResidentsResult | null>(null);
  const [pullResult, setPullResult] = useState<{ synced: number; failed: number; errors: string[] } | null>(null);
  const [isStartingRefresh, setIsStartingRefresh] = useState(false);

  const { data: sites, isLoading, error, refetch } = useGetImportPreview(
    undefined,
    {
      query: {
        queryKey: getGetImportPreviewQueryKey(),
        enabled: !isStartingRefresh,
        refetchInterval: (query) =>
          query.state.data?.some((site) => site.loading) ? 1_500 : false,
      },
    },
  );
  const isPreviewLoading = sites?.some((site) => site.loading) ?? false;
  const exportableSites = sites?.filter(site => !site.loading && !site.queued && !site.error && site.users.length > 0) ?? [];
  const handleExport = (siteId?: number) => {
    const exportSites = siteId === undefined ? exportableSites : exportableSites.filter(site => site.siteId === siteId);
    try {
      const count = downloadUnifiScanCsv(exportSites, siteId === undefined ? "all-scanned-sites" : `${exportSites[0]?.siteName ?? "site"}-${siteId}`);
      const omitted = siteId === undefined
        ? sites?.filter(site => site.loading || site.queued || site.error).map(site => site.siteName) ?? []
        : [];
      toast({
        title: `Exported ${count.toLocaleString()} scanned accounts`,
        description: omitted.length
          ? `Incomplete or failed sites excluded: ${omitted.join(", ")}. Export those sites after a successful scan.`
          : "Includes all scanned accounts, regardless of import selection or status.",
      });
    } catch (error) {
      toast({ title: "Export failed", description: error instanceof Error ? error.message : "Could not export scan results.", variant: "destructive" });
    }
  };

  const { mutate: doImport, isPending: isImporting } = useImportResidents({
    mutation: {
      onSuccess: (data) => {
        setImportResult(data);
        setPullResult(null);
        setSelected(new Map());
        // Local linkage is refreshed by every preview GET
        void refetch();
        void queryClient.invalidateQueries({ queryKey: getListResidentsQueryKey() });
        void queryClient.invalidateQueries({ queryKey: getGetDashboardStatsQueryKey() });
        void queryClient.invalidateQueries({ queryKey: getGetRecentActivityQueryKey() });
        toast({
          title: getImportOutcome(data).title,
          description: getImportOutcome(data).description,
          variant: getImportOutcome(data).hasErrors ? "destructive" : "default",
        });
      },
      onError: (err) => {
        toast({ title: "Import failed", description: err.message, variant: "destructive" });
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

  function handleImport() {
    const residents = [...selected.values()].map((s) => {
      const key = `${s.siteId}:${s.unifiUserId}`;
      return {
        ...s,
        unitNumber: unitNumbers[key] ?? s.unitNumber,
        address: addresses[key] ?? s.address,
      };
    });
    doImport({ data: { residents } });
  }

  async function handleRefresh(retrySiteId?: number) {
    if (isStartingRefresh || isPreviewLoading) return;
    setIsStartingRefresh(true);
    setSitePages(previous => retrySiteId === undefined ? {} : { ...previous, [retrySiteId]: 0 });
    // Clear only selections whose inventory will be replaced.
    setSelected((previous) => retrySiteId === undefined ? new Map() :
      new Map([...previous].filter(([, user]) => user.siteId !== retrySiteId)));
    try {
      await queryClient.cancelQueries({ queryKey: getGetImportPreviewQueryKey() });
      const refreshed = await getImportPreview(retrySiteId === undefined ? { refresh: true } : { retrySiteId });
      queryClient.setQueryData(getGetImportPreviewQueryKey(), refreshed);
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

  const totalSelected = selected.size;
  const totalAccounts = sites?.reduce((sum, s) => sum + s.users.length, 0) ?? 0;
  const totalLinked = sites?.reduce(
    (sum, s) => sum + s.users.filter((u) => u.matchStatus === "linked" || u.alreadyImported).length,
    0
  ) ?? 0;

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
            <Button
              variant="outline"
              size="sm"
              className="gap-2"
              disabled={exportableSites.length === 0 || isStartingRefresh}
              onClick={() => handleExport()}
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
                onClick={() => doPull()}
                disabled={isPulling}
                title="Re-fetch groups and credentials for all imported residents from UniFi"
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
              disabled={isLoading || isStartingRefresh || isPreviewLoading}
              title={isPreviewLoading ? "A UniFi inventory scan is already running" : "Start a fresh UniFi inventory scan"}
            >
              {isStartingRefresh || isPreviewLoading
                ? <Loader2 className="w-4 h-4 animate-spin" />
                : <RefreshCw className="w-4 h-4" />}
              {isStartingRefresh || isPreviewLoading ? "Scanning…" : sites?.length ? "Refresh Inventory" : "Scan UniFi"}
            </Button>
          </div>
        </div>

        {/* Result banners */}
        {importResult && (
          <Card className={`shadow-sm ${getImportOutcome(importResult).hasErrors ? "border-red-200 bg-red-50 text-red-900 dark:bg-red-950/20 dark:border-red-900 dark:text-red-300" : "border-green-200 bg-green-50 text-green-900 dark:bg-green-950/20 dark:border-green-900 dark:text-green-300"}`}>
            <CardContent className="pt-4 pb-4">
              <div className="flex items-start gap-3">
                {getImportOutcome(importResult).hasErrors
                  ? <AlertTriangle className="w-5 h-5 mt-0.5 shrink-0" />
                  : <CheckCircle className="w-5 h-5 mt-0.5 shrink-0 text-green-600 dark:text-green-500" />}
                <div className="flex-1 min-w-0">
                  <p className="font-semibold text-base">{getImportOutcome(importResult).title}</p>

                  <div className="flex flex-wrap gap-x-6 gap-y-2 mt-2 text-sm">
                    {importResult.imported > 0 && <span><strong>{importResult.imported}</strong> new profiles created</span>}
                    {importResult.linked > 0 && <span><strong>{importResult.linked}</strong> accounts newly linked</span>}
                    {importResult.updated > 0 && <span><strong>{importResult.updated}</strong> linked accounts updated</span>}
                    {importResult.needsReview > 0 && <span><strong>{importResult.needsReview}</strong> left for review</span>}
                    {importResult.skipped > 0 && <span><strong>{importResult.skipped}</strong> skipped</span>}
                  </div>

                  <p className="text-xs mt-3 opacity-80">{getImportOutcome(importResult).failed ? getImportOutcome(importResult).description : "Check the results and warnings below for any records left unchanged or incomplete controller details."}</p>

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

        {isLoading ? (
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
                    No scan results are available. Click Scan UniFi to read users from connected sites.
                    Opening this page does not contact UniFi.
                  </CardDescription>
                </CardHeader>
              </Card>
            ) : !isPreviewLoading && (
              <div className="flex items-center gap-2 text-sm text-muted-foreground bg-muted/30 p-3 rounded-lg border border-border/50">
                <Users className="w-4 h-4 text-primary/60 shrink-0" />
                Showing the last scan results. Click Refresh Inventory to check for changes in UniFi.
                Results are kept until the server restarts.
              </div>
            )}

            {totalSelected > 0 && (
              <div className="sticky top-4 z-20 transition-all duration-200">
                <Card className="border-primary/50 bg-card/95 backdrop-blur-sm shadow-lg ring-1 ring-primary/10">
                  <CardContent className="py-3 px-4 flex items-center justify-between gap-4 flex-wrap">
                    <div className="text-sm flex-1 min-w-[200px]">
                      <span className="font-semibold text-base">{totalSelected.toLocaleString()} of {totalAccounts.toLocaleString()} controller accounts selected</span>
                      <p className="text-muted-foreground text-xs mt-0.5">
                        Preview 'new' counts are estimates. True uniqueness is resolved safely during import.
                      </p>
                    </div>
                    <Button onClick={handleImport} disabled={isImporting} className="gap-2 shrink-0 shadow-sm">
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
                            onClick={() => handleExport(site.siteId)}
                            title={`Export scanned users from ${site.siteName}`}
                          >
                            <Download className="w-3.5 h-3.5" />
                            Export
                          </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              className="text-xs h-8 gap-1.5 bg-background"
                              disabled={isStartingRefresh || isPreviewLoading || isImporting || isPulling}
                              title={isPreviewLoading ? "Wait for the current scan to finish before refreshing" : `Refresh ${site.siteName} only`}
                              aria-label={`Refresh ${site.siteName}`}
                              onClick={() => void handleRefresh(site.siteId)}
                            >
                              <RefreshCw className={`w-3.5 h-3.5 ${site.loading && !site.queued ? "animate-spin" : ""}`} />
                              Refresh
                            </Button>
                          {!site.loading && actionableUsers.length > 0 && (
                            <Button
                              size="sm"
                              variant={allChecked ? "secondary" : "default"}
                              className="text-xs h-8 px-4"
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
                          ? "Sites are scanned one at a time. This site will start automatically when its turn arrives."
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
      </div>
    </Layout>
  );
}
