import { GateLinkButton } from "@/components/gate-link-review";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  SyncSession,
  SyncSessionMetadata,
  SyncSessionResidentResultStatus,
} from "@workspace/api-client-react";
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  History,
  Loader2,
  MinusCircle,
  RefreshCw,
  RotateCcw,
  XCircle,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

type ResidentStatus = SyncSessionResidentResultStatus;

interface SyncSessionReportProps {
  jobId?: string;
  running?: boolean;
  siteSlug?: string;
  onRetryStarted?: (jobId: string) => void;
}

interface SyncProgressSummary {
  id?: string;
  running: boolean;
}

interface RetryFailedResponse {
  jobId: string;
  batchId: string | null;
  total: number;
  running: true;
}

interface RetryFailedError {
  error?: string;
  residentIds?: number[];
}

class ApiError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const apiBase = import.meta.env.BASE_URL.replace(/\/$/, "");

async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`${apiBase}${path}`, { credentials: "include", signal });
  if (!response.ok) {
    throw new ApiError(response.status, `Request failed (${response.status})`);
  }
  return response.json() as Promise<T>;
}

function formatDate(value: string | null) {
  if (!value) return "Date unavailable";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Date unavailable" : date.toLocaleString();
}

function statusLabel(session: SyncSessionMetadata) {
  if (session.status === "completed" && (session.failed > 0 || session.notAttempted > 0)) {
    return "Completed with issues";
  }
  if (session.status === "completed") return "Completed";
  if (session.status === "running") return "Running";
  if (session.status === "stopped") return "Stopped";
  return "Failed";
}

function residentStatusLabel(status: ResidentStatus) {
  if (status === "passed") return "Passed";
  if (status === "failed") return "Failed";
  if (status === "not_attempted") return "Not attempted";
  return "Pending";
}

function csvCell(value: string | number) {
  let text = String(value);
  if (/^\s*[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

function downloadCsv(session: SyncSession) {
  const header = ["Resident ID", "Resident name", "Status", "Reason", "Console outcomes"];
  const rows = session.results.map((resident) => [
    resident.residentId,
    resident.residentName,
    residentStatusLabel(resident.status),
    resident.message ?? "",
    resident.siteResults.map((site) => {
      const outcome = site.success ? "Passed" : "Failed";
      return `${site.siteName} (${site.siteSlug}): ${outcome}${site.message ? ` — ${site.message}` : ""}`;
    }).join("; "),
  ]);
  const csv = [header, ...rows].map((row) => row.map(csvCell).join(",")).join("\r\n");
  const blob = new Blob([`\uFEFF${csv}`], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `sync-session-${session.id}.csv`;
  link.click();
  URL.revokeObjectURL(url);
}

function ResultBadge({ status }: { status: ResidentStatus }) {
  const icon = status === "passed"
    ? <CheckCircle2 className="h-3.5 w-3.5" />
    : status === "failed"
      ? <XCircle className="h-3.5 w-3.5" />
      : status === "not_attempted"
        ? <MinusCircle className="h-3.5 w-3.5" />
        : <Loader2 className="h-3.5 w-3.5" />;
  return (
    <Badge
      variant={status === "failed" ? "destructive" : status === "passed" ? "secondary" : "outline"}
      className="gap-1 whitespace-nowrap"
    >
      {icon}
      {residentStatusLabel(status)}
    </Badge>
  );
}

export function SyncSessionReport({ jobId, running, siteSlug, onRetryStarted }: SyncSessionReportProps) {
  const queryClient = useQueryClient();
  const [selectedId, setSelectedId] = useState<string | undefined>(jobId);
  const [open, setOpen] = useState(true);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<ResidentStatus | "all">("all");
  const [pageSize, setPageSize] = useState(25);
  const [page, setPage] = useState(1);
  const [selectedFailedIds, setSelectedFailedIds] = useState<Set<number>>(new Set());
  const [showRetryConfirm, setShowRetryConfirm] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [retryMessage, setRetryMessage] = useState<{ text: string; uncertain?: boolean } | null>(null);
  const [uncertainSince, setUncertainSince] = useState(0);
  const retryInFlight = useRef(false);
  const previousRunning = useRef(running);
  const siteQuery = siteSlug ? `?siteSlug=${encodeURIComponent(siteSlug)}` : "";

  const progressQuery = useQuery({
    queryKey: ["sync-job-progress"],
    queryFn: ({ signal }) => getJson<SyncProgressSummary>("/api/sync/residents/progress", signal),
    refetchInterval: 3_000,
    staleTime: 1_000,
    retry: false,
  });

  const historyQuery = useQuery({
    queryKey: ["sync-sessions", siteSlug ?? "all"],
    queryFn: () => getJson<SyncSessionMetadata[]>(`/api/sync/sessions${siteQuery}`),
    staleTime: 3_000,
    refetchInterval: (query) => {
      const sessions = query.state.data;
      const hasRunningSession = sessions?.some((item) => item.status === "running");
      const currentSessionNotListed = Boolean(
        running && jobId && !sessions?.some((item) => item.id === jobId),
      );
      return hasRunningSession || currentSessionNotListed ? 3_000 : false;
    },
  });
  const scopedHistory = useMemo(
    () => (historyQuery.data ?? []).filter(
      (item) => !siteSlug || (item.siteSlugs.length === 1 && item.siteSlugs[0] === siteSlug),
    ),
    [historyQuery.data, siteSlug],
  );

  useEffect(() => {
    if (jobId) {
      setSelectedId(jobId);
      void queryClient.invalidateQueries({ queryKey: ["sync-sessions"] });
    }
  }, [jobId, queryClient]);

  useEffect(() => {
    if (!selectedId && scopedHistory.length) {
      setSelectedId(scopedHistory[0].id);
    }
  }, [scopedHistory, selectedId]);

  const reportQuery = useQuery({
    queryKey: ["sync-session", selectedId],
    queryFn: () => getJson<SyncSession>(`/api/sync/sessions/${encodeURIComponent(selectedId!)}`),
    enabled: Boolean(selectedId),
    refetchInterval: (query) => query.state.data?.status === "running" ? 3_000 : false,
  });

  useEffect(() => {
    if (previousRunning.current && running === false) {
      void queryClient.invalidateQueries({ queryKey: ["sync-sessions"] });
      if (jobId) void queryClient.invalidateQueries({ queryKey: ["sync-session", jobId] });
    }
    previousRunning.current = running;
  }, [jobId, queryClient, running]);

  useEffect(() => {
    if (reportQuery.data && reportQuery.data.status !== "running") setOpen(true);
  }, [reportQuery.data?.id, reportQuery.data?.status]);

  useEffect(() => {
    setPage(1);
    setSearch("");
    setStatusFilter("all");
    setSelectedFailedIds(new Set());
    setShowRetryConfirm(false);
    setRetryMessage((current) => current?.uncertain ? current : null);
  }, [selectedId]);

  useEffect(() => {
    setPage(1);
  }, [search, statusFilter, pageSize]);

  const filteredResults = useMemo(() => {
    const normalized = search.trim().toLocaleLowerCase();
    return (reportQuery.data?.results ?? []).filter((resident) => {
      const matchesStatus = statusFilter === "all" || resident.status === statusFilter;
      const matchesSearch = !normalized
        || resident.residentName.toLocaleLowerCase().includes(normalized)
        || String(resident.residentId).includes(normalized);
      return matchesStatus && matchesSearch;
    });
  }, [reportQuery.data?.results, search, statusFilter]);

  const searchMatchingFailedResults = useMemo(() => {
    const normalized = search.trim().toLocaleLowerCase();
    return (reportQuery.data?.results ?? []).filter((resident) => (
      resident.status === "failed"
      && (
        !normalized
        || resident.residentName.toLocaleLowerCase().includes(normalized)
        || String(resident.residentId).includes(normalized)
      )
    ));
  }, [reportQuery.data?.results, search]);

  const pageCount = Math.max(1, Math.ceil(filteredResults.length / pageSize));
  const safePage = Math.min(page, pageCount);
  const visibleResults = filteredResults.slice((safePage - 1) * pageSize, safePage * pageSize);
  const session = reportQuery.data;
  const reportError = reportQuery.error instanceof ApiError ? reportQuery.error : undefined;
  const selectedSessionIsMissing = Boolean(
    selectedId && !scopedHistory.some((item) => item.id === selectedId),
  );
  const reportOutsideSiteScope = Boolean(
    siteSlug
    && session
    && (session.siteSlugs.length !== 1 || session.siteSlugs[0] !== siteSlug),
  );
  const allMatchingFailedSelected = searchMatchingFailedResults.length > 0
    && searchMatchingFailedResults.every((resident) => selectedFailedIds.has(resident.residentId));
  const someMatchingFailedSelected = searchMatchingFailedResults.some((resident) => selectedFailedIds.has(resident.residentId));
  const selectedFailedResults = (session?.results ?? []).filter(
    (resident) => resident.status === "failed" && selectedFailedIds.has(resident.residentId),
  );
  const progressFresh = Boolean(
    progressQuery.data
    && !progressQuery.isError
    && Date.now() - progressQuery.dataUpdatedAt <= 10_000,
  );
  const retryUnavailable = !progressFresh || progressQuery.isLoading;
  const anotherJobRunning = running === true || progressQuery.data?.running === true;
  const finalSourceAvailable = Boolean(
    selectedId
    && session
    && session.id === selectedId
    && session.status !== "running"
    && !reportQuery.isError
    && !reportQuery.isLoading,
  );
  const selectionMatchesSource = selectedFailedResults.length === selectedFailedIds.size;
  const retryDisabled = selectedFailedIds.size === 0
    || retrying
    || retryInFlight.current
    || !finalSourceAvailable
    || !selectionMatchesSource
    || anotherJobRunning
    || retryUnavailable
    || reportOutsideSiteScope
    || Boolean(retryMessage?.uncertain);

  const toggleFailed = (residentId: number) => {
    if (retrying) return;
    setSelectedFailedIds((previous) => {
      const next = new Set(previous);
      if (next.has(residentId)) next.delete(residentId);
      else next.add(residentId);
      return next;
    });
  };

  const toggleAllMatchingFailed = () => {
    if (retrying) return;
    setSelectedFailedIds((previous) => {
      const next = new Set(previous);
      if (allMatchingFailedSelected) {
        searchMatchingFailedResults.forEach((resident) => next.delete(resident.residentId));
      } else {
        searchMatchingFailedResults.forEach((resident) => next.add(resident.residentId));
      }
      return next;
    });
  };

  const refreshAfterUncertainRetry = async () => {
    const result = await progressQuery.refetch();
    if (
      result.isSuccess
      && result.dataUpdatedAt > uncertainSince
      && result.data?.running === false
    ) {
      setRetryMessage(null);
      setUncertainSince(0);
    }
  };

  const retrySelectedFailed = async () => {
    if (!selectedId || retryDisabled || retryInFlight.current) return;
    const sourceSessionId = selectedId;
    const residentIds = Array.from(selectedFailedIds);
    if (residentIds.length === 0) return;
    retryInFlight.current = true;
    setRetrying(true);
    setRetryMessage(null);
    try {
      // Stop an older progress response from landing after this retry is accepted.
      await queryClient.cancelQueries({ queryKey: ["sync-job-progress"] });
      const response = await fetch(
        `${apiBase}/api/sync/sessions/${encodeURIComponent(sourceSessionId)}/retry-failed`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({ residentIds }),
        },
      );
      const body = await response.json().catch(() => null) as RetryFailedResponse | RetryFailedError | null;
      if (!response.ok) {
        if (response.status === 400 || response.status === 404 || response.status === 409) {
          const error = body as RetryFailedError | null;
          const rejectedIds = error?.residentIds?.length
            ? ` Affected resident IDs: ${error.residentIds.join(", ")}.`
            : "";
          setRetryMessage({
            text: `${error?.error ?? `Retry was rejected (${response.status}).`}${rejectedIds}`,
          });
          setShowRetryConfirm(false);
          void progressQuery.refetch();
          void queryClient.invalidateQueries({ queryKey: ["sync-sessions"] });
          void queryClient.invalidateQueries({ queryKey: ["sync-session", sourceSessionId] });
          return;
        }
        throw new Error("Retry request outcome unknown");
      }
      const accepted = body as RetryFailedResponse | null;
      if (
        !accepted?.jobId
        || accepted.running !== true
        || accepted.total !== residentIds.length
      ) {
        throw new Error("Unexpected retry response");
      }
      // A page-level progress observer may have started another request while the
      // POST was pending. Cancel it before notifying the owner about the new ID.
      const progressCancellation = queryClient.cancelQueries({ queryKey: ["sync-job-progress"] });
      onRetryStarted?.(accepted.jobId);
      setShowRetryConfirm(false);
      setSelectedFailedIds(new Set());
      setSelectedId(accepted.jobId);
      setOpen(true);
      void progressCancellation.then(() => (
        queryClient.invalidateQueries({ queryKey: ["sync-job-progress"] })
      ));
      void queryClient.invalidateQueries({ queryKey: ["sync-sessions"] });
      void queryClient.invalidateQueries({ queryKey: ["sync-session", accepted.jobId] });
    } catch {
      const now = Date.now();
      setUncertainSince(now);
      setRetryMessage({
        text: "The retry request may have started a sync. Do not submit it again until sync progress has been refreshed and confirms no job is running.",
        uncertain: true,
      });
      setShowRetryConfirm(false);
      void queryClient.invalidateQueries({ queryKey: ["sync-job-progress"] });
      void queryClient.invalidateQueries({ queryKey: ["sync-sessions"] });
    } finally {
      retryInFlight.current = false;
      setRetrying(false);
    }
  };

  return (
    <Card data-testid="sync-session-report">
      <CardHeader className="space-y-3 pb-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <CardTitle className="flex items-center gap-2 text-lg">
            <History className="h-5 w-5 text-primary" />
            Sync session report
          </CardTitle>
          {session && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => downloadCsv(session)}
              disabled={reportQuery.isError}
              data-testid="button-download-sync-report"
            >
              <Download className="mr-2 h-4 w-4" />
              Download CSV
            </Button>
          )}
        </div>
        <p className="text-sm text-muted-foreground" data-testid="ez-tag-sync-paused">
          EZ-TAG syncing is paused for new syncs and retries. Tags remain saved.
          License plates, PINs, ordinary NFC cards, and access policies still sync.
          Older reports keep their original results.
        </p>
        <div className="max-w-xl">
          <label htmlFor="sync-session-history" className="mb-1 block text-xs font-medium text-muted-foreground">
            Saved session
          </label>
          <Select
            value={selectedId ?? ""}
            onValueChange={setSelectedId}
            disabled={
              retrying
              || retryInFlight.current
              || historyQuery.isLoading
              || (!historyQuery.data?.length && !selectedId)
            }
          >
            <SelectTrigger id="sync-session-history" data-testid="select-sync-session">
              <SelectValue placeholder={historyQuery.isLoading ? "Loading session history…" : "Select a saved session"} />
            </SelectTrigger>
            <SelectContent>
              {selectedSessionIsMissing && selectedId && (
                <SelectItem value={selectedId}>
                  {session
                    ? `${formatDate(session.startedAt)} · ${statusLabel(session)} · ${session.total} residents`
                    : `Current session · ${selectedId}`}
                </SelectItem>
              )}
              {scopedHistory.map((item) => (
                <SelectItem key={item.id} value={item.id}>
                  {formatDate(item.startedAt)} · {statusLabel(item)} · {item.total} residents
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {historyQuery.isError && (
            <div role="alert" className="mt-2 flex flex-wrap items-center gap-2 text-sm text-destructive" data-testid="error-sync-history">
              <span>Session history could not be loaded.</span>
              <Button
                variant="outline"
                size="sm"
                onClick={() => void historyQuery.refetch()}
                disabled={historyQuery.isFetching}
                data-testid="button-retry-sync-history"
              >
                {historyQuery.isFetching && <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />}
                Retry
              </Button>
            </div>
          )}
          {!historyQuery.isLoading && !historyQuery.isError && scopedHistory.length === 0 && !jobId && (
            <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-muted-foreground" data-testid="empty-sync-history">
              <span>No saved sync sessions are available yet.</span>
              <Button
                variant="outline"
                size="sm"
                onClick={() => void historyQuery.refetch()}
                disabled={historyQuery.isFetching}
                data-testid="button-refresh-empty-sync-history"
              >
                {historyQuery.isFetching && <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />}
                Check again
              </Button>
            </div>
          )}
        </div>
      </CardHeader>

      {!selectedId ? null : reportQuery.isLoading ? (
        <CardContent>
          <p className="flex items-center gap-2 text-sm text-muted-foreground" data-testid="loading-sync-report">
            <Loader2 className="h-4 w-4 animate-spin" />
            Loading saved session report…
          </p>
        </CardContent>
      ) : reportQuery.isError ? (
        <CardContent>
          <div role="alert" className="flex flex-wrap items-start gap-2 rounded-md border border-destructive/40 p-3 text-sm text-destructive" data-testid="error-sync-report">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <p>
              {reportError?.status === 404
                ? "No saved report is available for this session. Reports are recorded for runs started after this update."
                : "The session report could not be loaded. Try again shortly."}
            </p>
            <Button
              variant="outline"
              size="sm"
              className="ml-auto"
              onClick={() => void reportQuery.refetch()}
              disabled={reportQuery.isFetching}
              data-testid="button-retry-sync-report"
            >
              {reportQuery.isFetching && <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />}
              Retry
            </Button>
          </div>
        </CardContent>
      ) : session ? (
        <Collapsible open={open} onOpenChange={setOpen}>
          <CardContent className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant={session.status === "failed" ? "destructive" : "secondary"} data-testid="status-sync-session">
                    {statusLabel(session)}
                  </Badge>
                  <span className="text-sm text-muted-foreground">
                    Started {formatDate(session.startedAt)}
                  </span>
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  Last saved {formatDate(session.updatedAt)}
                  {session.finishedAt && ` · Finished ${formatDate(session.finishedAt)}`}
                </p>
                {session.status === "running" && (
                  <p className="mt-1 text-xs text-muted-foreground">This saved report refreshes every 3 seconds. Results are partial until the session finishes.</p>
                )}
                {session.status === "stopped" && (
                  <p className="mt-1 text-xs text-muted-foreground">Only residents processed before the session stopped are counted as passed.</p>
                )}
                {session.status === "failed" && (
                  <p className="mt-1 text-xs text-destructive">The sync job failed. Resident results below show what completed before the failure.</p>
                )}
              </div>
              <CollapsibleTrigger asChild>
                <Button variant="ghost" size="sm" data-testid="button-toggle-sync-report" aria-expanded={open}>
                  {open ? "Hide details" : "Show details"}
                  <ChevronDown className={`ml-2 h-4 w-4 transition-transform ${open ? "rotate-180" : ""}`} />
                </Button>
              </CollapsibleTrigger>
            </div>

            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4" aria-label="Session result totals">
              <div className="rounded-md border p-3">
                <p className="text-xs text-muted-foreground">Passed</p>
                <p className="text-2xl font-semibold text-green-700 dark:text-green-400" data-testid="count-sync-passed">{session.succeeded}</p>
              </div>
              <div className="rounded-md border p-3">
                <p className="text-xs text-muted-foreground">Failed</p>
                <p className="text-2xl font-semibold text-destructive" data-testid="count-sync-failed">{session.failed}</p>
              </div>
              <div className="rounded-md border p-3">
                <p className="text-xs text-muted-foreground">Not attempted</p>
                <p className="text-2xl font-semibold" data-testid="count-sync-not-attempted">{session.notAttempted}</p>
              </div>
              <div className="rounded-md border p-3">
                <p className="text-xs text-muted-foreground">Processed</p>
                <p className="text-2xl font-semibold" data-testid="count-sync-processed">{session.completed} / {session.total}</p>
              </div>
            </div>

            <CollapsibleContent className="space-y-4">
              {retryMessage && (
                <div
                  role="alert"
                  className="flex flex-wrap items-center gap-2 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive"
                  data-testid={retryMessage.uncertain ? "alert-retry-sync-uncertain" : "alert-retry-sync-error"}
                >
                  <AlertCircle className="h-4 w-4 shrink-0" />
                  <span className="flex-1">{retryMessage.text}</span>
                  {retryMessage.uncertain && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => void refreshAfterUncertainRetry()}
                      disabled={progressQuery.isFetching}
                      data-testid="button-refresh-progress-after-uncertain-retry"
                    >
                      <RefreshCw className={`mr-2 h-3.5 w-3.5 ${progressQuery.isFetching ? "animate-spin" : ""}`} />
                      Refresh progress
                    </Button>
                  )}
                </div>
              )}

              {reportOutsideSiteScope && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/5 p-3 text-sm"
                  data-testid="alert-retry-report-outside-site-scope"
                >
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700 dark:text-amber-400" />
                  <p>
                    This report includes other consoles, so it cannot be retried from the East Gate catch-up view.
                    Open <strong>Residents</strong> to review and retry this multi-console session.
                  </p>
                </div>
              )}

              <div className="flex flex-col gap-3 sm:flex-row">
                <Input
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder="Search resident name or ID"
                  aria-label="Search report residents"
                  className="sm:max-w-sm"
                  data-testid="input-search-sync-report"
                />
                <Select value={statusFilter} onValueChange={(value) => setStatusFilter(value as ResidentStatus | "all")}>
                  <SelectTrigger className="sm:w-48" aria-label="Filter report by status" data-testid="select-sync-status-filter">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All statuses</SelectItem>
                    <SelectItem value="passed">Passed</SelectItem>
                    <SelectItem value="failed">Failed</SelectItem>
                    <SelectItem value="not_attempted">Not attempted</SelectItem>
                    <SelectItem value="pending">Pending</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border bg-muted/20 p-3">
                <div>
                  <p className="text-sm font-medium" data-testid="text-selected-failed-count">
                    {selectedFailedIds.size} failed resident{selectedFailedIds.size === 1 ? "" : "s"} selected
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Select all includes all {searchMatchingFailedResults.length} failed resident{searchMatchingFailedResults.length === 1 ? "" : "s"} matching the current search across every report page.
                  </p>
                  {retryUnavailable && (
                    <p className="mt-1 text-xs text-destructive" data-testid="text-retry-progress-unavailable">
                      Retry is disabled until current sync progress is available and fresh.
                    </p>
                  )}
                </div>
                <div className="flex flex-wrap gap-2">
                  {selectedFailedIds.size > 0 && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setSelectedFailedIds(new Set())}
                      disabled={retrying}
                      data-testid="button-clear-failed-selection"
                    >
                      Clear selection
                    </Button>
                  )}
                  <Button
                    size="sm"
                    onClick={() => setShowRetryConfirm(true)}
                    disabled={retryDisabled}
                    data-testid="button-retry-selected-failed"
                  >
                    {retrying ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <RotateCcw className="mr-2 h-4 w-4" />}
                    Retry selected failed ({selectedFailedIds.size})
                  </Button>
                </div>
              </div>

              {session.results.length === 0 ? (
                <p className="rounded-md border p-4 text-sm text-muted-foreground" data-testid="empty-sync-results">
                  This session does not have any resident results yet.
                </p>
              ) : filteredResults.length === 0 ? (
                <p className="rounded-md border p-4 text-sm text-muted-foreground" data-testid="empty-filtered-sync-results">
                  No residents match the current search and status filter.
                </p>
              ) : (
                <div className="rounded-md border">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead className="w-12">
                          <Checkbox
                            checked={allMatchingFailedSelected ? true : someMatchingFailedSelected ? "indeterminate" : false}
                            onCheckedChange={toggleAllMatchingFailed}
                            disabled={searchMatchingFailedResults.length === 0 || retrying}
                            aria-label={`Select all ${searchMatchingFailedResults.length} failed residents matching the current search across all pages`}
                            data-testid="checkbox-select-all-failed-results"
                          />
                        </TableHead>
                        <TableHead className="w-24">ID</TableHead>
                        <TableHead className="min-w-48">Resident</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead className="min-w-72">Reason and console outcomes</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {visibleResults.map((resident) => (
                        <TableRow key={resident.residentId} data-testid={`row-sync-result-${resident.residentId}`}>
                          <TableCell>
                            {resident.status === "failed" && (
                              <Checkbox
                                checked={selectedFailedIds.has(resident.residentId)}
                                onCheckedChange={() => toggleFailed(resident.residentId)}
                                disabled={retrying}
                                aria-label={`Select failed resident ${resident.residentName}`}
                                data-testid={`checkbox-retry-failed-${resident.residentId}`}
                              />
                            )}
                          </TableCell>
                          <TableCell className="font-mono text-xs">{resident.residentId}</TableCell>
                          <TableCell className="font-medium">{resident.residentName}</TableCell>
                          <TableCell><ResultBadge status={resident.status} /></TableCell>
                          <TableCell>
                            {resident.message ? (
                              <p className="break-words text-sm text-destructive [overflow-wrap:anywhere]">{resident.message}</p>
                            ) : (
                              <span className="text-sm text-muted-foreground">{resident.status === "pending" ? "Waiting to be processed" : "No issue reported"}</span>
                            )}
                            {resident.siteResults.filter(site => !site.success).map(site => (
                              <GateLinkButton key={site.siteId} id={resident.residentId} siteId={site.siteId} siteName={site.siteName} message={site.message} />
                            ))}
                            {resident.siteResults.length > 0 && (
                              <details className="mt-1 text-xs">
                                <summary className="cursor-pointer text-muted-foreground" data-testid={`button-console-results-${resident.residentId}`}>
                                  Console outcomes ({resident.siteResults.length})
                                </summary>
                                <ul className="mt-2 space-y-1">
                                  {resident.siteResults.map((site) => (
                                    <li key={site.siteId} className="break-words [overflow-wrap:anywhere]">
                                      <span className={site.success ? "text-green-700 dark:text-green-400" : "text-destructive"}>
                                        {site.siteName}: {site.success ? "Passed" : "Failed"}
                                      </span>
                                      {site.message && <span className="text-muted-foreground"> — {site.message}</span>}
                                    </li>
                                  ))}
                                </ul>
                              </details>
                            )}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}

              {filteredResults.length > 0 && (
                <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
                  <span className="text-muted-foreground" data-testid="text-sync-report-range">
                    {((safePage - 1) * pageSize) + 1}–{Math.min(safePage * pageSize, filteredResults.length)} of {filteredResults.length}
                  </span>
                  <div className="flex items-center gap-2">
                    <Select value={String(pageSize)} onValueChange={(value) => setPageSize(Number(value))}>
                      <SelectTrigger className="w-28" aria-label="Rows per page" data-testid="select-sync-page-size">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="25">25 rows</SelectItem>
                        <SelectItem value="50">50 rows</SelectItem>
                      </SelectContent>
                    </Select>
                    <Button
                      variant="outline"
                      size="icon"
                      onClick={() => setPage(Math.max(1, safePage - 1))}
                      disabled={safePage === 1}
                      aria-label="Previous page"
                      data-testid="button-sync-previous-page"
                    >
                      <ChevronLeft className="h-4 w-4" />
                    </Button>
                    <span className="whitespace-nowrap">Page {safePage} of {pageCount}</span>
                    <Button
                      variant="outline"
                      size="icon"
                      onClick={() => setPage(Math.min(pageCount, safePage + 1))}
                      disabled={safePage === pageCount}
                      aria-label="Next page"
                      data-testid="button-sync-next-page"
                    >
                      <ChevronRight className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
              )}
            </CollapsibleContent>
          </CardContent>
        </Collapsible>
      ) : null}

      <Dialog open={showRetryConfirm} onOpenChange={(nextOpen) => !retrying && setShowRetryConfirm(nextOpen)}>
        <DialogContent data-testid="dialog-confirm-retry-failed">
          <DialogHeader>
            <DialogTitle>Confirm failed resident retry</DialogTitle>
            <DialogDescription>
              Start a new sync session for {selectedFailedResults.length} selected failed resident{selectedFailedResults.length === 1 ? "" : "s"}?
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 text-sm">
            <p className="rounded-md border bg-muted/30 p-3" data-testid="text-retry-destination-scope">
              {siteSlug === "east-gate-nvr"
                ? "East Gate ONLY: this remains a catch-up sync. "
                : "The retry keeps the original sync source and scope. "}
              Each resident is sent only to destinations that failed in the original session. Successful destinations, approvals, and batch membership are left unchanged.
            </p>
            <div>
              <p className="mb-2 font-medium">Selected failures and original failed destinations:</p>
              <ul className="max-h-56 space-y-2 overflow-y-auto rounded-md border p-3" data-testid="list-confirm-retry-failed">
                {selectedFailedResults.map((resident) => {
                  const failedSites = resident.siteResults.filter((site) => !site.success);
                  return (
                    <li key={resident.residentId}>
                      <span className="font-medium">{resident.residentName}</span>
                      <span className="text-muted-foreground"> (ID {resident.residentId}) — </span>
                      <span className="text-destructive">
                        {failedSites.length > 0
                          ? failedSites.map((site) => site.siteName).join(", ")
                          : "Original failed destination recorded by the server"}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </div>
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setShowRetryConfirm(false)}
              disabled={retrying}
              data-testid="button-cancel-retry-failed"
            >
              Cancel
            </Button>
            <Button
              onClick={() => void retrySelectedFailed()}
              disabled={retryDisabled}
              data-testid="button-confirm-retry-failed"
            >
              {retrying && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Retry {selectedFailedResults.length} failed
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}