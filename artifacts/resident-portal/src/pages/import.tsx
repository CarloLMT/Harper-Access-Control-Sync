import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Layout } from "@/components/layout";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { useToast } from "@/hooks/use-toast";
import { downloadUnifiScanCsv } from "@/lib/unifi-scan-csv";
import {
  useGetImportPreview,
  getImportPreview,
  getGetImportPreviewQueryKey,
  useImportResidents,
  usePullFromUnifi,
} from "@workspace/api-client-react";
import type { UnifiImportCandidate } from "@workspace/api-client-react";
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
  Car,
} from "lucide-react";

interface SelectedUser {
  siteId: number;
  unifiUserId: string;
  firstName: string;
  lastName: string;
  email: string;
  unitNumber: string;
  address: string;
}

const USERS_PER_PAGE = 50;

interface UserRowProps {
  user: UnifiImportCandidate;
  siteId: number;
  selected: boolean;
  onToggle: (user: UnifiImportCandidate, checked: boolean) => void;
  unitNumber: string;
  address: string;
  onUnitChange: (unifiUserId: string, val: string) => void;
  onAddressChange: (unifiUserId: string, val: string) => void;
}

function UserRow({ user, siteId: _siteId, selected, onToggle, unitNumber, address, onUnitChange, onAddressChange }: UserRowProps) {
  const hasGroups = user.groups.length > 0;
  const hasCredentials = user.credentialCount > 0;
  const hasPlates = user.licensePlateCount > 0;

  return (
    <div className={`flex items-start gap-3 py-3 border-b last:border-0 ${user.alreadyImported ? "opacity-50" : ""}`}>
      <Checkbox
        checked={selected}
        disabled={user.alreadyImported}
        onCheckedChange={(checked) => onToggle(user, !!checked)}
        className="mt-1 shrink-0"
      />
      <div className="flex-1 min-w-0 space-y-1.5">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="font-medium text-sm">{user.firstName} {user.lastName}</span>
          {user.email && <span className="text-xs text-muted-foreground">{user.email}</span>}
          {user.alreadyImported && <Badge variant="secondary" className="text-xs">Already imported</Badge>}
        </div>

        {/* UniFi data preview */}
        <div className="flex items-center gap-3 flex-wrap">
          {hasGroups && (
            <div className="flex items-center gap-1 flex-wrap">
              {user.groups.map((g) => (
                <Badge key={g} variant="outline" className="text-xs h-5 font-normal">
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
          {hasPlates && (
            <span className="flex items-center gap-1 text-xs text-muted-foreground">
              <Car className="w-3 h-3" />
              {user.licensePlateCount} plate{user.licensePlateCount !== 1 ? "s" : ""}
            </span>
          )}
          {!hasGroups && !hasCredentials && !hasPlates && !user.alreadyImported && (
            <span className="text-xs text-muted-foreground">No groups or credentials in UniFi</span>
          )}
        </div>

        {selected && !user.alreadyImported && (
          <div className="flex gap-2 flex-wrap">
            <div className="flex-1 min-w-28">
              <Label className="text-xs text-muted-foreground mb-1 block">Unit # <span className="text-muted-foreground/60">(optional)</span></Label>
              <Input
                value={unitNumber}
                onChange={(e) => onUnitChange(user.unifiUserId, e.target.value)}
                placeholder="e.g. 101"
                className="h-7 text-xs"
              />
            </div>
            <div className="flex-[2] min-w-40">
              <Label className="text-xs text-muted-foreground mb-1 block">Address <span className="text-muted-foreground/60">(optional)</span></Label>
              <Input
                value={address}
                onChange={(e) => onAddressChange(user.unifiUserId, e.target.value)}
                placeholder="e.g. 123 Preserve Blvd"
                className="h-7 text-xs"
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
  const [importResult, setImportResult] = useState<{ imported: number; skipped: number; errors: string[] } | null>(null);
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
        title: `Exported ${count.toLocaleString()} scanned users`,
        description: omitted.length
          ? `Incomplete or failed sites excluded: ${omitted.join(", ")}. Export those sites after a successful scan.`
          : "Includes all scanned users, regardless of import selection or status.",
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
        // Local linkage is refreshed by every preview GET; do not rescan all
        // controllers just because residents were imported into this database.
        void refetch();
        toast({
          title: `Import complete`,
          description: `${data.imported} imported, ${data.skipped} skipped${data.errors.length ? `, ${data.errors.length} errors` : ""}`,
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
          description: `${data.synced} residents synced${data.failed > 0 ? `, ${data.failed} failed` : ""}`,
          variant: data.failed > 0 ? "destructive" : "default",
        });
      },
      onError: (err) => {
        toast({ title: "Pull from UniFi failed", description: err.message, variant: "destructive" });
      },
    },
  });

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
          unitNumber: unitNumbers[user.unifiUserId] ?? "",
          address: addresses[user.unifiUserId] ?? "",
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
        if (u.alreadyImported) continue;
        const key = `${siteId}:${u.unifiUserId}`;
        if (checked) {
          next.set(key, {
            siteId,
            unifiUserId: u.unifiUserId,
            firstName: u.firstName,
            lastName: u.lastName,
            email: u.email ?? "",
            unitNumber: unitNumbers[u.unifiUserId] ?? "",
            address: addresses[u.unifiUserId] ?? "",
          });
        } else {
          next.delete(key);
        }
      }
      return next;
    });
  }

  function handleImport() {
    const residents = [...selected.values()].map((s) => ({
      ...s,
      unitNumber: unitNumbers[s.unifiUserId] ?? s.unitNumber,
      address: addresses[s.unifiUserId] ?? s.address,
    }));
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
  const totalAlreadyImported = sites?.reduce(
    (sum, s) => sum + s.users.filter((u) => u.alreadyImported).length,
    0
  ) ?? 0;
  const totalImportable = sites?.reduce(
    (sum, s) => sum + s.users.filter((u) => !u.alreadyImported).length,
    0
  ) ?? 0;

  return (
    <Layout>
      <div className="max-w-3xl space-y-6">
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div>
            <h1 className="text-3xl font-bold tracking-tight">Import from UniFi</h1>
            <p className="text-muted-foreground mt-2">
              Pull existing UniFi users into ResiSync as residents. Groups, credentials, and license plates are synced automatically.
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
            {totalAlreadyImported > 0 && (
              <Button
                variant="outline"
                size="sm"
                className="gap-2"
                onClick={() => doPull()}
                disabled={isPulling}
                title="Re-fetch groups, credentials, and license plates for all imported residents from UniFi"
              >
                {isPulling ? <Loader2 className="w-4 h-4 animate-spin" /> : <CloudDownload className="w-4 h-4" />}
                Pull from UniFi
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              className="gap-2"
              onClick={() => void handleRefresh()}
              disabled={isLoading || isStartingRefresh || isPreviewLoading}
              title={isPreviewLoading ? "A UniFi inventory scan is already running" : "Start a fresh UniFi inventory scan"}
            >
              {isStartingRefresh || isPreviewLoading
                ? <Loader2 className="w-4 h-4 animate-spin" />
                : <RefreshCw className="w-4 h-4" />}
              {isStartingRefresh || isPreviewLoading ? "Scanning…" : sites?.length ? "Refresh" : "Scan UniFi"}
            </Button>
          </div>
        </div>

        {/* Result banners */}
        {importResult && (
          <Card className="border-green-200 bg-green-50 dark:bg-green-950/20 dark:border-green-900">
            <CardContent className="pt-4 pb-3">
              <div className="flex items-start gap-2 text-sm text-green-800 dark:text-green-300">
                <CheckCircle className="w-4 h-4 mt-0.5 shrink-0" />
                <div>
                  <p className="font-semibold">Import complete</p>
                  <p>{importResult.imported} resident{importResult.imported !== 1 ? "s" : ""} imported, {importResult.skipped} skipped.</p>
                  <p className="text-xs mt-0.5 opacity-80">Groups, credentials, and license plates were pulled from UniFi automatically.</p>
                  {importResult.errors.length > 0 && (
                    <ul className="mt-1 space-y-0.5 text-red-700 dark:text-red-400">
                      {importResult.errors.map((e, i) => <li key={i}>⚠ {e}</li>)}
                    </ul>
                  )}
                </div>
              </div>
            </CardContent>
          </Card>
        )}

        {pullResult && (
          <Card className={pullResult.failed > 0 ? "border-amber-200 bg-amber-50 dark:bg-amber-950/20" : "border-green-200 bg-green-50 dark:bg-green-950/20 dark:border-green-900"}>
            <CardContent className="pt-4 pb-3">
              <div className={`flex items-start gap-2 text-sm ${pullResult.failed > 0 ? "text-amber-800 dark:text-amber-300" : "text-green-800 dark:text-green-300"}`}>
                {pullResult.failed > 0
                  ? <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
                  : <CheckCircle className="w-4 h-4 mt-0.5 shrink-0" />
                }
                <div>
                  <p className="font-semibold">Pull from UniFi complete</p>
                  <p>
                    {pullResult.synced} resident{pullResult.synced !== 1 ? "s" : ""} synced
                    {pullResult.failed > 0 ? `, ${pullResult.failed} failed` : ""}.
                  </p>
                  <p className="text-xs mt-0.5 opacity-80">Groups, credentials, and license plates updated from UniFi.</p>
                  {pullResult.errors.length > 0 && (
                    <ul className="mt-1 space-y-0.5 text-red-700 dark:text-red-400">
                      {pullResult.errors.slice(0, 5).map((e, i) => <li key={i}>⚠ {e}</li>)}
                      {pullResult.errors.length > 5 && <li>…and {pullResult.errors.length - 5} more</li>}
                    </ul>
                  )}
                </div>
              </div>
            </CardContent>
          </Card>
        )}

        {isLoading ? (
          <Card>
            <CardContent className="flex items-center gap-3 py-8 text-muted-foreground">
              <Loader2 className="w-5 h-5 animate-spin" />
              Checking for previous scan results…
            </CardContent>
          </Card>
        ) : error ? (
          <Card className="border-red-200">
            <CardContent className="py-6 text-sm text-red-600 break-words">
              Failed to fetch import preview: {error.message}
            </CardContent>
          </Card>
        ) : (
          <>
            {!sites?.length ? (
              <Card>
                <CardHeader>
                  <CardTitle className="text-base">Not scanned yet</CardTitle>
                  <CardDescription>
                    No scan results are available. Click Scan UniFi to read users from connected sites.
                    Opening this page does not contact UniFi.
                  </CardDescription>
                </CardHeader>
              </Card>
            ) : !isPreviewLoading && (
              <p className="text-sm text-muted-foreground">
                Showing the last scan results. Click Refresh to check for changes in UniFi.
                Results are kept until the server restarts.
              </p>
            )}
            {exportableSites.length > 0 && (
              <p className="text-xs text-muted-foreground">
                CSV exports include all users from completed scans, not just selected users.
                Scanning or failed sites are excluded. Credentials and plates are exported as counts, as shown in the scan.
              </p>
            )}
            {totalSelected > 0 && (
              <div className="sticky top-0 z-20">
                <Card className="border-primary bg-card shadow-md">
                  <CardContent className="py-3 flex items-center justify-between gap-3 flex-wrap">
                    <div className="text-sm">
                      <span className="font-medium">{totalSelected.toLocaleString()} of {totalImportable.toLocaleString()} selected</span>
                      <p className="text-muted-foreground text-xs mt-1">Groups &amp; credentials will be pulled from UniFi automatically</p>
                    </div>
                    <Button onClick={handleImport} disabled={isImporting} className="gap-2 shrink-0">
                      {isImporting
                        ? <><Loader2 className="w-4 h-4 animate-spin" /> Importing…</>
                        : <><Download className="w-4 h-4" /> Import {totalSelected.toLocaleString()} resident{totalSelected !== 1 ? "s" : ""}</>
                      }
                    </Button>
                  </CardContent>
                </Card>
              </div>
            )}
            {sites?.map((site) => {
              const isExpanded = expanded[site.siteId] !== false;
              const importable = site.users.filter((u) => !u.alreadyImported);
              const alreadyDone = site.users.filter((u) => u.alreadyImported);
              const siteSelected = importable.filter((u) =>
                selected.has(`${site.siteId}:${u.unifiUserId}`)
              ).length;
              const allChecked = importable.length > 0 && siteSelected === importable.length;
              const pageCount = Math.max(1, Math.ceil(site.users.length / USERS_PER_PAGE));
              const page = Math.min(sitePages[site.siteId] ?? 0, pageCount - 1);
              const firstRow = page * USERS_PER_PAGE;
              const visibleUsers = site.users.slice(firstRow, firstRow + USERS_PER_PAGE);

              return (
                <Card key={site.siteId}>
                  <CardHeader className="pb-2">
                    <div className="flex items-center justify-between gap-3 flex-wrap">
                      <div>
                        <CardTitle className="flex items-center gap-2 text-base">
                          <Users className="w-4 h-4 text-primary" />
                          {site.siteName}
                          {site.error && (
                            <Badge variant="destructive" className="text-xs font-normal">Error</Badge>
                          )}
                          {site.loading && (
                            <Badge variant="secondary" className="text-xs font-normal gap-1">
                              <Loader2 className="w-3 h-3 animate-spin" />
                              {site.queued ? "Queued" : "Scanning"}
                            </Badge>
                          )}
                        </CardTitle>
                        <CardDescription className="mt-0.5 break-words">
                          {site.queued
                            ? "Waiting for the preceding site to finish…"
                            : site.loading
                            ? `${site.progressCount} users scanned so far…`
                            : site.error
                            ? site.error
                            : `${site.users.length} users — ${importable.length} ready to import, ${alreadyDone.length} already in ResiSync`}
                        </CardDescription>
                      </div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <Button
                          size="sm"
                          variant="outline"
                          className="text-xs h-7 gap-1"
                          disabled={isStartingRefresh || site.loading || site.queued || !!site.error || site.users.length === 0}
                          onClick={() => handleExport(site.siteId)}
                          title={`Export scanned users from ${site.siteName}`}
                        >
                          <Download className="w-3 h-3" />
                          Export CSV
                        </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            className="text-xs h-7 gap-1"
                            disabled={isStartingRefresh || isPreviewLoading || isImporting || isPulling}
                            title={isPreviewLoading ? "Wait for the current scan to finish before refreshing" : `Refresh ${site.siteName} only`}
                            aria-label={`Refresh ${site.siteName}`}
                            onClick={() => void handleRefresh(site.siteId)}
                          >
                            <RefreshCw className={`w-3 h-3 ${site.loading && !site.queued ? "animate-spin" : ""}`} />
                            Refresh
                          </Button>
                        {!site.loading && importable.length > 0 && (
                          <Button
                            size="sm"
                            variant="outline"
                            className="text-xs h-7"
                            onClick={() => toggleAll(site.siteId, importable, !allChecked)}
                          >
                            {allChecked ? "Deselect all" : "Select all"}
                          </Button>
                        )}
                        <Button
                          size="icon"
                          variant="ghost"
                          className="h-7 w-7"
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
                    <CardContent className="pt-0">
                      <div className="flex items-center justify-end gap-3 border-b border-border/50 pb-2 pt-1">
                        <span className="text-xs tabular-nums text-muted-foreground" aria-live="polite">
                          {firstRow + 1}–{Math.min(firstRow + USERS_PER_PAGE, site.users.length)} of {site.users.length.toLocaleString()}
                        </span>
                        {pageCount > 1 && (
                          <nav className="flex items-center gap-0.5" aria-label={`${site.siteName} user pages`}>
                            <Button
                              size="icon"
                              variant="ghost"
                              className="h-8 w-8 rounded-md text-muted-foreground disabled:opacity-30"
                              disabled={page === 0}
                              aria-label={`Previous page for ${site.siteName}`}
                              title="Previous 50 users"
                              onClick={() => setSitePages(p => ({ ...p, [site.siteId]: page - 1 }))}
                            ><ChevronLeft className="h-4 w-4" /></Button>
                            <Button
                              size="icon"
                              variant="ghost"
                              className="h-8 w-8 rounded-md text-muted-foreground disabled:opacity-30"
                              disabled={page + 1 >= pageCount}
                              aria-label={`Next page for ${site.siteName}`}
                              title="Next 50 users"
                              onClick={() => setSitePages(p => ({ ...p, [site.siteId]: page + 1 }))}
                            ><ChevronRight className="h-4 w-4" /></Button>
                          </nav>
                        )}
                      </div>
                      {visibleUsers.map((user) => (
                        <UserRow
                          key={user.unifiUserId}
                          user={user}
                          siteId={site.siteId}
                          selected={selected.has(`${site.siteId}:${user.unifiUserId}`)}
                          onToggle={(u, checked) => toggleUser(site.siteId, u, checked)}
                          unitNumber={unitNumbers[user.unifiUserId] ?? ""}
                          address={addresses[user.unifiUserId] ?? ""}
                          onUnitChange={(id, val) => setUnitNumbers((p) => ({ ...p, [id]: val }))}
                          onAddressChange={(id, val) => setAddresses((p) => ({ ...p, [id]: val }))}
                        />
                      ))}
                    </CardContent>
                  )}
                  {isExpanded && site.loading && (
                    <CardContent className="pt-0 text-sm text-muted-foreground pb-4 flex items-center gap-2">
                      <Loader2 className="w-4 h-4 animate-spin" />
                      {site.queued
                        ? "Sites are scanned one at a time. This site will start automatically when its turn arrives."
                        : "Reading the full UniFi inventory in small batches. East and West Gate use 25 users per request to reduce timeouts. Timed-out pages are retried twice. You can leave this page and return while it runs."}
                    </CardContent>
                  )}
                  {isExpanded && !site.loading && !site.error && site.users.length === 0 && (
                    <CardContent className="pt-0 text-sm text-muted-foreground pb-4">
                      No users found on this site.
                    </CardContent>
                  )}
                </Card>
              );
            })}

          </>
        )}
      </div>
    </Layout>
  );
}
