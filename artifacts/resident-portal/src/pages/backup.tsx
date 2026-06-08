import { useRef, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Layout } from "@/components/layout";
import { Card, CardContent } from "@/components/ui/card";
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
  RefreshCw,
  CheckCircle2,
  AlertCircle,
  Clock,
  HardDrive,
  FolderArchive,
  Upload,
  TriangleAlert,
  PackageOpen,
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

export default function BackupPage() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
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
      toast({ title: "Backup complete", description: `${result.name} (${formatBytes(result.sizeBytes)}) saved.` });
      void queryClient.invalidateQueries({ queryKey: ["backup-list"] });
    },
    onError: (err) => {
      toast({ title: "Backup failed", description: err instanceof Error ? err.message : "Unknown error", variant: "destructive" });
    },
  });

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
      toast({ title: "Download failed", variant: "destructive" });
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
      toast({ title: "Restore failed", description: err instanceof Error ? err.message : "Unknown error", variant: "destructive" });
    } finally {
      setIsRestoring(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const mostRecent = backups?.[0];
  const totalSize = backups?.reduce((s, b) => s + b.sizeBytes, 0) ?? 0;

  return (
    <Layout>
      <div className="p-6 max-w-3xl mx-auto space-y-6">

        {/* Page header */}
        <div className="flex items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2.5">
              <Database className="w-6 h-6 text-muted-foreground" />
              Database Backups
            </h1>
            <p className="text-sm text-muted-foreground mt-1">
              Full snapshots created daily at midnight UTC — last 14 kept automatically.
            </p>
          </div>
          <Button onClick={() => createMutation.mutate()} disabled={createMutation.isPending} className="gap-2 shrink-0">
            <RefreshCw className={`w-4 h-4 ${createMutation.isPending ? "animate-spin" : ""}`} />
            {createMutation.isPending ? "Backing up…" : "Back Up Now"}
          </Button>
        </div>

        {/* Stats row */}
        <div className="grid grid-cols-3 gap-3">
          <Card>
            <CardContent className="pt-4 pb-4 text-center">
              <div className="text-2xl font-bold">{isLoading ? "—" : (backups?.length ?? 0)}</div>
              <div className="text-xs text-muted-foreground mt-0.5">Snapshots stored</div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="pt-4 pb-4 text-center">
              {isLoading ? <Skeleton className="h-7 w-20 mx-auto" /> : mostRecent ? (
                <>
                  <div className="text-sm font-semibold text-green-600 flex items-center justify-center gap-1">
                    <CheckCircle2 className="w-3.5 h-3.5" />{timeAgo(mostRecent.createdAt)}
                  </div>
                  <div className="text-xs text-muted-foreground mt-0.5">Last backup</div>
                </>
              ) : (
                <>
                  <div className="text-sm text-muted-foreground flex items-center justify-center gap-1">
                    <AlertCircle className="w-3.5 h-3.5" />Never
                  </div>
                  <div className="text-xs text-muted-foreground mt-0.5">Last backup</div>
                </>
              )}
            </CardContent>
          </Card>
          <Card>
            <CardContent className="pt-4 pb-4 text-center">
              {isLoading ? <Skeleton className="h-7 w-16 mx-auto" /> : (
                <>
                  <div className="text-sm font-semibold">{formatBytes(totalSize)}</div>
                  <div className="text-xs text-muted-foreground mt-0.5">Total size</div>
                </>
              )}
            </CardContent>
          </Card>
        </div>

        {/* Backup history + download as zip */}
        <Card>
          <div className="flex items-center justify-between px-5 pt-5 pb-3">
            <div>
              <div className="font-semibold text-sm">Backup History</div>
              <div className="text-xs text-muted-foreground mt-0.5">
                {backups && backups.length > 0
                  ? `${backups.length} snapshot${backups.length !== 1 ? "s" : ""} — download all as a single zip file`
                  : "No backups yet"}
              </div>
            </div>
            <Button
              variant="outline"
              size="sm"
              className="gap-2 shrink-0"
              onClick={() => void handleDownloadAll()}
              disabled={downloadingAll || !backups || backups.length === 0}
            >
              <FolderArchive className={`w-4 h-4 ${downloadingAll ? "animate-pulse" : ""}`} />
              {downloadingAll ? "Preparing…" : "Download .zip"}
            </Button>
          </div>

          <CardContent className="pt-0 pb-2">
            {isLoading ? (
              <div className="space-y-2 py-2">
                {[1, 2, 3].map((i) => (
                  <div key={i} className="flex items-center gap-3 py-2">
                    <Skeleton className="h-4 w-48" />
                    <Skeleton className="h-3 w-28 ml-auto" />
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
                <PackageOpen className="w-8 h-8 mx-auto mb-2 opacity-30" />
                No backups yet — click <strong>Back Up Now</strong> to create the first one.
              </div>
            ) : (
              <div className="divide-y">
                {backups.map((backup, i) => (
                  <div key={backup.key} className="flex items-center gap-3 py-2.5">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-mono text-foreground truncate">{backup.name}</span>
                        {i === 0 && <Badge variant="secondary" className="text-[10px] px-1.5 py-0 shrink-0">Latest</Badge>}
                      </div>
                    </div>
                    <div className="flex items-center gap-3 text-xs text-muted-foreground shrink-0">
                      <span className="flex items-center gap-1">
                        <Clock className="w-3 h-3" />{formatDate(backup.createdAt)}
                      </span>
                      <span className="flex items-center gap-1">
                        <HardDrive className="w-3 h-3" />{formatBytes(backup.sizeBytes)}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        {/* Restore from file */}
        <Card>
          <div className="px-5 pt-5 pb-3">
            <div className="font-semibold text-sm flex items-center gap-2">
              <Upload className="w-4 h-4 text-muted-foreground" />
              Restore from Backup
            </div>
            <p className="text-xs text-muted-foreground mt-1">
              Upload a <code className="font-mono bg-muted px-1 rounded">.sql.gz</code> file to restore the database.{" "}
              <span className="text-destructive font-medium">This will overwrite all current data.</span>
            </p>
          </div>
          <CardContent className="pt-1 pb-5">
            <input
              ref={fileInputRef}
              type="file"
              accept=".sql.gz,application/gzip"
              onChange={handleFileChange}
              className="hidden"
            />
            <Button
              variant="outline"
              className="gap-2 border-destructive/40 text-destructive hover:bg-destructive/5"
              disabled={isRestoring}
              onClick={() => fileInputRef.current?.click()}
            >
              <Upload className={`w-4 h-4 ${isRestoring ? "animate-pulse" : ""}`} />
              {isRestoring ? "Restoring…" : "Choose .sql.gz file to restore…"}
            </Button>
            {isRestoring && (
              <p className="text-xs text-muted-foreground mt-2 animate-pulse">Restoring database — this may take a moment…</p>
            )}
          </CardContent>
        </Card>

      </div>

      {/* Confirm restore dialog */}
      <AlertDialog open={!!pendingFile} onOpenChange={(open) => { if (!open) setPendingFile(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2 text-destructive">
              <TriangleAlert className="w-5 h-5" />
              Restore database?
            </AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2 text-sm">
                <p>You are about to restore from <strong className="font-mono text-xs">{pendingFile?.name}</strong>.</p>
                <p className="font-semibold text-destructive">This will permanently overwrite all current data and cannot be undone.</p>
                <p>Are you sure you want to continue?</p>
              </div>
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
    </Layout>
  );
}
