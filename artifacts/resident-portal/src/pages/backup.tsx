import { useEffect, useRef, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Layout } from "@/components/layout";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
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
  Database,
  RefreshCw,
  CheckCircle2,
  AlertCircle,
  Clock,
  HardDrive,
  FolderArchive,
  Upload,
  TriangleAlert,
  Download,
} from "lucide-react";

interface BackupEntry {
  key: string;
  name: string;
  createdAt: string;
  sizeBytes: number;
  scope: "development" | "production" | "legacy";
}

type RestoreState = "idle" | "pending" | "running" | "succeeded" | "failed" | "interrupted";

interface RestoreCapabilities {
  replacementAllowed: boolean;
  reason?: string;
}

interface RestoreStatus {
  jobId?: string;
  state: RestoreState;
  stage?: string;
  error?: string;
  safetyBackupName?: string;
  tableCount?: number;
  residentCount?: number;
}

const RESTORE_JOB_KEY = "backupRestoreJobId";
const RESTORE_CONFIRMATION = "RESTORE BACKUP";

// Normalize legacy persisted job messages without changing internal safety checks
// or the stage identifiers used by the restore worker.
function restoreMessage(message: string): string {
  return message
    .replace(/Database replacement is (?:disabled|prohibited) (?:in production|outside development|outside the development runtime)\.?/gi, "Restore is unavailable in this environment.")
    .replace(/Database replacement is available only in development\.?/gi, "Restore is unavailable in this environment.")
    .replace(/Development data was not replaced\./g, "Existing data was not changed.")
    .replace(/development data/gi, "current data")
    .replace(/(?:live |pinned )?development database/gi, "database")
    .replace(/development cluster/gi, "database cluster")
    .replace(/\bDevelopment\b/g, "Application")
    .replace(/\bdevelopment\b/g, "application")
    .replace(/\bReplacement\b/g, "Restore")
    .replace(/\breplacement\b/g, "restore")
    .replace(/\breplacing\b/gi, "restoring");
}

async function responseError(res: Response, fallback: string): Promise<Error> {
  try {
    const body = await res.json() as { error?: string; reason?: string };
    return new Error(restoreMessage(body.error ?? body.reason ?? fallback));
  } catch {
    return new Error(fallback);
  }
}

async function fetchRestoreCapabilities(): Promise<RestoreCapabilities> {
  const res = await fetch("/api/backup/restore-capabilities", { credentials: "include" });
  if (!res.ok) throw await responseError(res, "Could not determine whether restore is available");
  return res.json() as Promise<RestoreCapabilities>;
}

async function fetchRestoreStatus(jobId: string): Promise<RestoreStatus> {
  const res = await fetch(`/api/backup/restore-status?jobId=${encodeURIComponent(jobId)}`, {
    credentials: "include",
  });
  if (!res.ok) throw await responseError(res, "Could not check restore status");
  return res.json() as Promise<RestoreStatus>;
}

function formatBytes(bytes: number): string {
  if (bytes === 0) return "0 B";
  const k = 1024;
  const sizes = ["B", "KB", "MB", "GB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
}

function formatDate(iso: string): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleString(undefined, {
    year: "numeric", month: "short", day: "numeric",
    hour: "2-digit", minute: "2-digit",
  });
}

function timeAgo(iso: string): string {
  if (!iso) return "";
  const diff = Date.now() - new Date(iso).getTime();
  const hours = Math.floor(diff / 3_600_000);
  const days = Math.floor(hours / 24);
  if (days > 0) return `${days}d ago`;
  if (hours > 0) return `${hours}h ago`;
  const mins = Math.floor(diff / 60_000);
  return mins <= 1 ? "just now" : `${mins}m ago`;
}

async function fetchBackups(): Promise<BackupEntry[]> {
  const res = await fetch("/api/backup/list");
  if (!res.ok) throw new Error("Failed to load backups");
  const data = await res.json() as { backups: BackupEntry[] };
  return data.backups;
}

async function triggerBackup(): Promise<{ name: string; sizeBytes: number }> {
  const res = await fetch("/api/backup/create", { method: "POST" });
  const data = await res.json() as { error?: string; name?: string; sizeBytes?: number };
  if (!res.ok) throw new Error(data.error ?? "Backup failed");
  return data as { name: string; sizeBytes: number };
}

async function downloadZip(url: string, filename: string): Promise<void> {
  const res = await fetch(url);
  if (!res.ok) throw new Error("Download failed");
  const blob = await res.blob();
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}

export default function BackupPage() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [downloadingKey, setDownloadingKey] = useState<string | null>(null);
  const [downloadingAll, setDownloadingAll] = useState(false);
  const [isSubmittingRestore, setIsSubmittingRestore] = useState(false);
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [confirmation, setConfirmation] = useState("");
  const [restoreJobId, setRestoreJobId] = useState<string | null>(
    () => sessionStorage.getItem(RESTORE_JOB_KEY),
  );
  const [restoreStatus, setRestoreStatus] = useState<RestoreStatus | null>(null);
  const [restoreStatusError, setRestoreStatusError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const {
    data: restoreCapabilities,
    isLoading: capabilitiesLoading,
    error: capabilitiesError,
  } = useQuery({
    queryKey: ["backup-restore-capabilities"],
    queryFn: fetchRestoreCapabilities,
    staleTime: 60_000,
    retry: false,
  });

  const { data: backups, isLoading, error } = useQuery({
    queryKey: ["backup-list"],
    queryFn: fetchBackups,
    staleTime: 30_000,
  });

  const createMutation = useMutation({
    mutationFn: triggerBackup,
    onSuccess: (result) => {
      toast({ title: "Backup complete", description: `${result.name} (${formatBytes(result.sizeBytes)}) saved.` });
      void queryClient.invalidateQueries({ queryKey: ["backup-list"] });
    },
    onError: (err) => {
      toast({ title: "Backup failed", description: err instanceof Error ? err.message : "Unknown error", variant: "destructive" });
    },
  });

  useEffect(() => {
    if (!restoreJobId) return;

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const poll = async () => {
      try {
        const status = await fetchRestoreStatus(restoreJobId);
        if (cancelled) return;
        setRestoreStatus(status);
        setRestoreStatusError(null);
        if (status.state === "pending" || status.state === "running") {
          timer = setTimeout(() => void poll(), 2_000);
        }
      } catch (err) {
        if (cancelled) return;
        setRestoreStatusError(err instanceof Error ? err.message : "Could not check restore status");
        timer = setTimeout(() => void poll(), 2_000);
      }
    };

    void poll();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [restoreJobId]);

  useEffect(() => {
    if (restoreStatus?.state !== "succeeded") return;
    queryClient.clear();
    sessionStorage.removeItem(RESTORE_JOB_KEY);
  }, [queryClient, restoreStatus?.state]);

  const handleDownloadOne = async (backup: BackupEntry) => {
    setDownloadingKey(backup.key);
    try {
      const zipName = backup.name.replace(/\.sql\.gz$/, ".zip");
      await downloadZip(`/api/backup/${backup.key}/download-zip`, zipName);
    } catch {
      toast({ title: "Download failed", variant: "destructive" });
    } finally {
      setDownloadingKey(null);
    }
  };

  const handleDownloadAll = async () => {
    setDownloadingAll(true);
    try {
      const date = new Date().toISOString().slice(0, 10);
      await downloadZip("/api/backup/download-all", `backups-${date}.zip`);
    } catch {
      toast({ title: "Download all failed", variant: "destructive" });
    } finally {
      setDownloadingAll(false);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const name = file.name.toLowerCase();
    if (!name.endsWith(".zip") && !name.endsWith(".sql.gz")) {
      toast({ title: "Invalid file", description: "Please select a .zip or .sql.gz backup file.", variant: "destructive" });
      e.target.value = "";
      return;
    }
    setConfirmation("");
    setPendingFile(file);
  };

  const handleRestoreConfirm = async () => {
    if (!pendingFile || confirmation !== RESTORE_CONFIRMATION || !restoreCapabilities?.replacementAllowed) return;
    setIsSubmittingRestore(true);
    try {
      const form = new FormData();
      form.append("file", pendingFile);
      form.append("confirmation", RESTORE_CONFIRMATION);
      const res = await fetch("/api/backup/restore", {
        method: "POST",
        credentials: "include",
        body: form,
      });
      if (!res.ok) throw await responseError(res, "Database restore could not be started");
      const data = await res.json() as { jobId: string };
      if (!data.jobId) throw new Error("The server did not return a restore job ID");
      sessionStorage.setItem(RESTORE_JOB_KEY, data.jobId);
      setRestoreStatus({ jobId: data.jobId, state: "pending", stage: "Restore queued" });
      setRestoreJobId(data.jobId);
      setRestoreStatusError(null);
      setPendingFile(null);
      setConfirmation("");
      if (fileInputRef.current) fileInputRef.current.value = "";
    } catch (err) {
      toast({ title: "Restore not started", description: err instanceof Error ? err.message : "Unknown error", variant: "destructive" });
    } finally {
      setIsSubmittingRestore(false);
    }
  };

  const currentBackups = backups?.filter(b => b.scope !== "legacy");
  const mostRecent = currentBackups?.[0];
  const totalSize = currentBackups?.reduce((s, b) => s + b.sizeBytes, 0) ?? 0;
  const restoreRunning = restoreStatus?.state === "pending" || restoreStatus?.state === "running";
  const restoreBusy = isSubmittingRestore || restoreRunning || (!!restoreJobId && !restoreStatus);

  return (
    <Layout>
      <div className="p-6 max-w-4xl mx-auto space-y-6">

        {/* Header */}
        <div className="flex items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
              <Database className="w-6 h-6" />
              Database Backups
            </h1>
            <p className="text-sm text-muted-foreground mt-1">
              Full database snapshots — automatically created daily at midnight UTC, retaining the latest 14 per environment.
            </p>
          </div>
          <Button onClick={() => createMutation.mutate()} disabled={createMutation.isPending || restoreBusy} className="gap-2 shrink-0">
            <RefreshCw className={`w-4 h-4 ${createMutation.isPending ? "animate-spin" : ""}`} />
            {createMutation.isPending ? "Backing up…" : "Back Up Now"}
          </Button>
        </div>

        {/* Stats */}
        <div className="grid grid-cols-3 gap-4">
          <Card>
            <CardContent className="pt-5 text-center">
              <div className="text-2xl font-bold">{isLoading ? "—" : (currentBackups?.length ?? 0)}</div>
              <div className="text-xs text-muted-foreground mt-1">This environment's backups</div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="pt-5 text-center">
              {isLoading ? <Skeleton className="h-6 w-20 mx-auto" /> : mostRecent ? (
                <>
                  <div className="text-sm font-semibold text-green-600 dark:text-green-400 flex items-center justify-center gap-1">
                    <CheckCircle2 className="w-3.5 h-3.5" />{timeAgo(mostRecent.createdAt)}
                  </div>
                  <div className="text-xs text-muted-foreground mt-1">Last backup</div>
                </>
              ) : (
                <>
                  <div className="text-sm text-muted-foreground flex items-center justify-center gap-1">
                    <AlertCircle className="w-3.5 h-3.5" />Never
                  </div>
                  <div className="text-xs text-muted-foreground mt-1">Last backup</div>
                </>
              )}
            </CardContent>
          </Card>
          <Card>
            <CardContent className="pt-5 text-center">
              {isLoading ? <Skeleton className="h-6 w-16 mx-auto" /> : (
                <>
                  <div className="text-sm font-semibold">{formatBytes(totalSize)}</div>
                  <div className="text-xs text-muted-foreground mt-1">Total size</div>
                </>
              )}
            </CardContent>
          </Card>
        </div>

        {/* Backup list */}
        <Card>
          <CardHeader className="pb-3">
            <div className="flex items-center justify-between gap-4">
              <div>
                <CardTitle className="text-base">Backup History</CardTitle>
                <CardDescription className="mt-0.5">
                  This environment keeps its latest 14 regular backups independently. Recovery copies are not automatically deleted.
                  Legacy history is preserved separately; its original environment is unknown.
                </CardDescription>
              </div>
              <Button
                variant="outline"
                size="sm"
                className="gap-2 shrink-0"
                onClick={() => void handleDownloadAll()}
                disabled={downloadingAll || !backups || backups.length === 0}
              >
                <FolderArchive className={`w-4 h-4 ${downloadingAll ? "animate-pulse" : ""}`} />
                {downloadingAll ? "Preparing…" : "Download All (.zip)"}
              </Button>
            </div>
          </CardHeader>
          <CardContent>
            {!isLoading && !error && currentBackups?.length === 0 && (
              <p className="text-sm text-muted-foreground pb-4">
                No backups in this environment's new history yet. Preserved legacy snapshots below are not assigned to either environment.
              </p>
            )}
            {isLoading ? (
              <div className="space-y-3">
                {[1, 2, 3].map((i) => (
                  <div key={i} className="flex items-center justify-between py-2">
                    <div className="space-y-1.5">
                      <Skeleton className="h-4 w-52" />
                      <Skeleton className="h-3 w-32" />
                    </div>
                    <Skeleton className="h-9 w-32" />
                  </div>
                ))}
              </div>
            ) : error ? (
              <div className="py-6 text-center text-sm text-destructive flex items-center justify-center gap-2">
                <AlertCircle className="w-4 h-4" />
                Could not load backups. Check that Object Storage is configured.
              </div>
            ) : !backups || backups.length === 0 ? (
              <div className="py-8 text-center text-sm text-muted-foreground">
                <Database className="w-8 h-8 mx-auto mb-3 opacity-30" />
                No backups yet — click <strong>Back Up Now</strong> to create the first one.
              </div>
            ) : (
              <div className="divide-y">
                {[...backups.filter(b => b.scope !== "legacy"), ...backups.filter(b => b.scope === "legacy")].map((backup, i, displayed) => {
                  const zipName = backup.name.replace(/\.sql\.gz$/, ".zip");
                  return (
                    <div key={backup.key}>
                      {(i === 0 || backup.scope !== displayed[i - 1].scope) && (
                        <h3 className="text-sm font-semibold pt-5 pb-2">
                          {backup.scope === "legacy" ? "Preserved Legacy History — origin unknown" : `${backup.scope === "production" ? "Production" : "Development"} Backup History`}
                        </h3>
                      )}
                    <div className="flex items-center justify-between py-3 gap-4">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-mono font-medium truncate">{zipName}</span>
                          {backup.scope === "legacy"
                            ? <Badge variant="outline" className="text-xs shrink-0">Legacy · preserved</Badge>
                            : i === 0 && <Badge variant="secondary" className="text-xs shrink-0">Latest</Badge>}
                        </div>
                        <div className="flex items-center gap-3 mt-1 text-xs text-muted-foreground">
                          <span className="flex items-center gap-1">
                            <Clock className="w-3 h-3" />{formatDate(backup.createdAt)}
                          </span>
                          <span className="flex items-center gap-1">
                            <HardDrive className="w-3 h-3" />{formatBytes(backup.sizeBytes)}
                          </span>
                        </div>
                      </div>
                      <Button
                        size="sm"
                        variant="outline"
                        className="gap-1.5 shrink-0"
                        disabled={downloadingKey === backup.key}
                        onClick={() => void handleDownloadOne(backup)}
                      >
                        <Download className={`w-3.5 h-3.5 ${downloadingKey === backup.key ? "animate-pulse" : ""}`} />
                        {downloadingKey === backup.key ? "Downloading…" : "Download .zip"}
                      </Button>
                    </div>
                    </div>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>

        {/* Restore from backup */}
        <Card className="border-amber-200 bg-amber-50/40 dark:border-amber-800 dark:bg-amber-950/20">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm text-amber-800 dark:text-amber-200 flex items-center gap-2">
              <Upload className="w-4 h-4" />
              Restore from Backup
            </CardTitle>
            <CardDescription className="text-amber-700 dark:text-amber-300">
              Upload a backup as a single-backup{" "}
              <code className="font-mono text-xs bg-amber-100 dark:bg-amber-900 px-1 rounded">.zip</code> or{" "}
              <code className="font-mono text-xs bg-amber-100 dark:bg-amber-900 px-1 rounded">.sql.gz</code>.{" "}
              Use only a trusted backup file.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm">
              <p className="font-semibold text-destructive">All current data will be overwritten, including staff accounts.</p>
              <p className="mt-1 text-muted-foreground">A safety backup of the current database is created before any data is cleared.</p>
            </div>
            <input
              ref={fileInputRef}
              type="file"
              accept=".zip,.sql.gz,application/gzip,application/zip"
              onChange={handleFileChange}
              className="hidden"
            />
            <Button
              variant="outline"
              className="gap-2 border-amber-400 text-amber-800 hover:bg-amber-100 dark:border-amber-600 dark:text-amber-300 dark:hover:bg-amber-900"
              disabled={restoreBusy || capabilitiesLoading || !restoreCapabilities?.replacementAllowed}
              onClick={() => fileInputRef.current?.click()}
            >
              <Upload className={`w-4 h-4 ${restoreBusy ? "animate-pulse" : ""}`} />
              {restoreBusy ? "Restoring backup…" : "Choose backup file…"}
            </Button>
            {!capabilitiesLoading && !restoreCapabilities?.replacementAllowed && (
              <p className="text-sm text-amber-800 dark:text-amber-300">
                {restoreMessage(restoreCapabilities?.reason ?? (capabilitiesError instanceof Error ? capabilitiesError.message : "Restore is unavailable in this environment."))}
              </p>
            )}
            {restoreStatus && restoreStatus.state !== "idle" && (
              <div className="rounded-md border bg-background p-4 text-sm space-y-2" role="status">
                <div className="flex items-center gap-2 font-semibold">
                  {(restoreStatus.state === "pending" || restoreStatus.state === "running") && <RefreshCw className="h-4 w-4 animate-spin" />}
                  {restoreStatus.state === "succeeded" && <CheckCircle2 className="h-4 w-4 text-green-600" />}
                  {(restoreStatus.state === "failed" || restoreStatus.state === "interrupted") && <AlertCircle className="h-4 w-4 text-destructive" />}
                  {restoreStatus.state === "pending" ? "Restore pending" :
                    restoreStatus.state === "running" ? "Restore in progress" :
                    restoreStatus.state === "succeeded" ? "Backup restored successfully" :
                    restoreStatus.state === "failed" ? "Restore failed" : "Restore interrupted"}
                </div>
                {restoreStatus.stage && <p>Stage: <span className="font-medium">{restoreMessage(restoreStatus.stage)}</span></p>}
                {restoreStatus.safetyBackupName && (
                  <p>Safety backup: <code className="font-mono text-xs">{restoreStatus.safetyBackupName}</code></p>
                )}
                {restoreStatus.state === "succeeded" && (
                  <>
                    {(restoreStatus.tableCount !== undefined || restoreStatus.residentCount !== undefined) && (
                      <p className="text-muted-foreground">
                        {restoreStatus.tableCount !== undefined && `${restoreStatus.tableCount} tables`}
                        {restoreStatus.tableCount !== undefined && restoreStatus.residentCount !== undefined && " · "}
                        {restoreStatus.residentCount !== undefined && `${restoreStatus.residentCount} residents`}
                      </p>
                    )}
                    <p className="font-semibold">Sign in with a staff account from the restored backup.</p>
                    <Button onClick={() => { window.location.href = "/login"; }}>Sign in</Button>
                  </>
                )}
                {restoreStatus.state === "failed" && (
                  <p className="text-destructive">{restoreMessage(restoreStatus.error ?? "The restore failed. The database was not restored successfully.")}</p>
                )}
                {restoreStatus.state === "interrupted" && (
                  <p className="text-destructive">The operation was interrupted. Review the server state and safety backup before taking action. It will not retry automatically.</p>
                )}
              </div>
            )}
            {restoreStatusError && restoreRunning && (
              <p className="text-sm text-destructive">Status check failed: {restoreStatusError}. Retrying status only…</p>
            )}
          </CardContent>
        </Card>

      </div>

      {/* Confirm dialog */}
      <AlertDialog open={!!pendingFile} onOpenChange={(open) => {
        if (!open && !isSubmittingRestore) {
          setPendingFile(null);
          setConfirmation("");
          if (fileInputRef.current) fileInputRef.current.value = "";
        }
      }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2 text-destructive">
              <TriangleAlert className="w-5 h-5" />
               Restore from backup?
            </AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2 text-sm">
                <p>Backup file: <strong className="font-mono text-xs">{pendingFile?.name}</strong></p>
                <p className="font-semibold text-destructive">This permanently overwrites all current data, including staff accounts, with the contents of the backup.</p>
                <p>A safety backup is created before any data is cleared. Continue only with a trusted backup file.</p>
                <label htmlFor="restore-confirmation" className="block font-medium text-foreground pt-2">
                  Type <code className="font-mono">{RESTORE_CONFIRMATION}</code> to continue
                </label>
                <Input
                  id="restore-confirmation"
                  value={confirmation}
                  onChange={(event) => setConfirmation(event.target.value)}
                  autoComplete="off"
                  disabled={isSubmittingRestore}
                />
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isSubmittingRestore} onClick={() => {
              setPendingFile(null);
              setConfirmation("");
              if (fileInputRef.current) fileInputRef.current.value = "";
            }}>
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-white hover:bg-destructive/90"
              disabled={confirmation !== RESTORE_CONFIRMATION || isSubmittingRestore}
              onClick={() => void handleRestoreConfirm()}
            >
              {isSubmittingRestore ? "Starting restore…" : "Restore backup"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Layout>
  );
}
