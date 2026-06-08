import { useRef, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Layout } from "@/components/layout";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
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
  Download,
  RefreshCw,
  CheckCircle2,
  AlertCircle,
  Clock,
  HardDrive,
  FolderArchive,
  Upload,
  TriangleAlert,
} from "lucide-react";

interface BackupEntry {
  key: string;
  name: string;
  createdAt: string;
  sizeBytes: number;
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
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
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

export default function BackupPage() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [downloadingKey, setDownloadingKey] = useState<string | null>(null);
  const [downloadingAll, setDownloadingAll] = useState(false);
  const [isRestoring, setIsRestoring] = useState(false);
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const { data: backups, isLoading, error } = useQuery({
    queryKey: ["backup-list"],
    queryFn: fetchBackups,
    staleTime: 30_000,
  });

  const createMutation = useMutation({
    mutationFn: triggerBackup,
    onSuccess: (result) => {
      toast({
        title: "Backup complete",
        description: `${result.name} (${formatBytes(result.sizeBytes)}) saved.`,
      });
      void queryClient.invalidateQueries({ queryKey: ["backup-list"] });
    },
    onError: (err) => {
      toast({
        title: "Backup failed",
        description: err instanceof Error ? err.message : "Unknown error",
        variant: "destructive",
      });
    },
  });

  const handleDownload = async (backup: BackupEntry) => {
    setDownloadingKey(backup.key);
    try {
      const res = await fetch(`/api/backup/${backup.key}/download`);
      if (!res.ok) throw new Error("Download failed");
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = backup.name;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      toast({ title: "Download failed", variant: "destructive" });
    } finally {
      setDownloadingKey(null);
    }
  };

  const handleDownloadAll = async () => {
    setDownloadingAll(true);
    try {
      const res = await fetch("/api/backup/download-all");
      if (!res.ok) throw new Error("Download failed");
      const blob = await res.blob();
      const date = new Date().toISOString().slice(0, 10);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `backups-${date}.zip`;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      toast({ title: "Download all failed", variant: "destructive" });
    } finally {
      setDownloadingAll(false);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.name.endsWith(".sql.gz")) {
      toast({ title: "Invalid file", description: "Please select a .sql.gz backup file.", variant: "destructive" });
      e.target.value = "";
      return;
    }
    setPendingFile(file);
  };

  const handleRestoreConfirm = async () => {
    if (!pendingFile) return;
    setIsRestoring(true);
    setPendingFile(null);
    try {
      const form = new FormData();
      form.append("file", pendingFile);
      const res = await fetch("/api/backup/restore", { method: "POST", body: form });
      const data = await res.json() as { ok?: boolean; error?: string };
      if (!res.ok) throw new Error(data.error ?? "Restore failed");
      toast({ title: "Restore complete", description: "Database has been restored successfully." });
      void queryClient.invalidateQueries({ queryKey: ["backup-list"] });
    } catch (err) {
      toast({
        title: "Restore failed",
        description: err instanceof Error ? err.message : "Unknown error",
        variant: "destructive",
      });
    } finally {
      setIsRestoring(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const mostRecent = backups?.[0];

  return (
    <Layout>
      <div className="p-6 max-w-4xl mx-auto space-y-6">
        {/* Header */}
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
              <Database className="w-6 h-6" />
              Database Backups
            </h1>
            <p className="text-sm text-muted-foreground mt-1">
              Full database snapshots — automatically created daily at midnight UTC, kept for 14 days.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              onClick={() => void handleDownloadAll()}
              disabled={downloadingAll || !backups || backups.length === 0}
              className="gap-2"
            >
              <FolderArchive className={`w-4 h-4 ${downloadingAll ? "animate-pulse" : ""}`} />
              {downloadingAll ? "Preparing…" : "Download All (.zip)"}
            </Button>
            <Button
              onClick={() => createMutation.mutate()}
              disabled={createMutation.isPending}
              className="gap-2"
            >
              <RefreshCw className={`w-4 h-4 ${createMutation.isPending ? "animate-spin" : ""}`} />
              {createMutation.isPending ? "Backing up…" : "Back Up Now"}
            </Button>
          </div>
        </div>

        {/* Status cards */}
        <div className="grid grid-cols-3 gap-4">
          <Card>
            <CardContent className="pt-5 text-center">
              <div className="text-2xl font-bold">{isLoading ? "—" : (backups?.length ?? 0)}</div>
              <div className="text-xs text-muted-foreground mt-1">Backups stored</div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="pt-5 text-center">
              {isLoading ? (
                <Skeleton className="h-6 w-20 mx-auto" />
              ) : mostRecent ? (
                <>
                  <div className="text-sm font-semibold text-green-600 dark:text-green-400 flex items-center justify-center gap-1">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    {timeAgo(mostRecent.createdAt)}
                  </div>
                  <div className="text-xs text-muted-foreground mt-1">Last backup</div>
                </>
              ) : (
                <>
                  <div className="text-sm text-muted-foreground flex items-center justify-center gap-1">
                    <AlertCircle className="w-3.5 h-3.5" />
                    Never
                  </div>
                  <div className="text-xs text-muted-foreground mt-1">Last backup</div>
                </>
              )}
            </CardContent>
          </Card>
          <Card>
            <CardContent className="pt-5 text-center">
              {isLoading ? (
                <Skeleton className="h-6 w-16 mx-auto" />
              ) : (
                <>
                  <div className="text-sm font-semibold">
                    {backups && backups.length > 0
                      ? formatBytes(backups.reduce((s, b) => s + b.sizeBytes, 0))
                      : "0 B"}
                  </div>
                  <div className="text-xs text-muted-foreground mt-1">Total size</div>
                </>
              )}
            </CardContent>
          </Card>
        </div>

        {/* Backup list */}
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">Backup History</CardTitle>
            <CardDescription>
              Download any backup to restore from it. Each file is a gzip-compressed SQL dump.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {isLoading ? (
              <div className="space-y-3">
                {[1, 2, 3].map((i) => (
                  <div key={i} className="flex items-center justify-between py-2">
                    <div className="space-y-1.5">
                      <Skeleton className="h-4 w-52" />
                      <Skeleton className="h-3 w-32" />
                    </div>
                    <Skeleton className="h-8 w-24" />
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
                {backups.map((backup, i) => (
                  <div key={backup.key} className="flex items-center justify-between py-3 gap-4">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-mono truncate">{backup.name}</span>
                        {i === 0 && (
                          <Badge variant="secondary" className="text-xs shrink-0">Latest</Badge>
                        )}
                      </div>
                      <div className="flex items-center gap-3 mt-0.5 text-xs text-muted-foreground">
                        <span className="flex items-center gap-1">
                          <Clock className="w-3 h-3" />
                          {formatDate(backup.createdAt)}
                        </span>
                        <span className="flex items-center gap-1">
                          <HardDrive className="w-3 h-3" />
                          {formatBytes(backup.sizeBytes)}
                        </span>
                      </div>
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      className="gap-1.5 text-xs shrink-0"
                      disabled={downloadingKey === backup.key}
                      onClick={() => void handleDownload(backup)}
                    >
                      <Download className={`w-3.5 h-3.5 ${downloadingKey === backup.key ? "animate-pulse" : ""}`} />
                      {downloadingKey === backup.key ? "Downloading…" : "Download"}
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        {/* Restore from file */}
        <Card className="border-red-200 bg-red-50/40 dark:border-red-900 dark:bg-red-950/20">
          <CardHeader className="pb-2">
            <CardTitle className="text-base flex items-center gap-2 text-red-800 dark:text-red-200">
              <Upload className="w-4 h-4" />
              Restore from Backup
            </CardTitle>
            <CardDescription className="text-red-700 dark:text-red-300">
              Upload a <code className="font-mono text-xs bg-red-100 dark:bg-red-900 px-1 rounded">.sql.gz</code> backup file to restore the database. <strong>This will overwrite all current data.</strong>
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="flex items-center gap-3">
              <input
                ref={fileInputRef}
                type="file"
                accept=".sql.gz,application/gzip"
                onChange={handleFileChange}
                className="hidden"
                id="restore-file-input"
              />
              <Button
                variant="outline"
                className="gap-2 border-red-300 text-red-700 hover:bg-red-100 dark:border-red-700 dark:text-red-300 dark:hover:bg-red-900"
                disabled={isRestoring}
                onClick={() => fileInputRef.current?.click()}
              >
                <Upload className={`w-4 h-4 ${isRestoring ? "animate-pulse" : ""}`} />
                {isRestoring ? "Restoring database…" : "Choose backup file to restore…"}
              </Button>
              {isRestoring && (
                <span className="text-xs text-muted-foreground animate-pulse">This may take a moment…</span>
              )}
            </div>
          </CardContent>
        </Card>

        {/* Confirm restore dialog */}
        <AlertDialog open={!!pendingFile} onOpenChange={(open) => { if (!open) setPendingFile(null); }}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle className="flex items-center gap-2 text-destructive">
                <TriangleAlert className="w-5 h-5" />
                Restore database?
              </AlertDialogTitle>
              <AlertDialogDescription className="space-y-2">
                <span className="block">
                  You are about to restore from <strong className="font-mono text-xs">{pendingFile?.name}</strong>.
                </span>
                <span className="block font-semibold text-destructive">
                  This will permanently overwrite all current data and cannot be undone.
                </span>
                <span className="block">Are you sure you want to continue?</span>
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel onClick={() => { setPendingFile(null); if (fileInputRef.current) fileInputRef.current.value = ""; }}>
                Cancel
              </AlertDialogCancel>
              <AlertDialogAction
                className="bg-destructive text-white hover:bg-destructive/90"
                onClick={() => void handleRestoreConfirm()}
              >
                Yes, restore database
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
    </Layout>
  );
}
