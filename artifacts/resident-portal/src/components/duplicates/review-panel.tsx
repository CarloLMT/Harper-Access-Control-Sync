import { useState } from "react";
import { format } from "date-fns";
import { DatabaseBackup, Download, ShieldAlert } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { downloadReportCsv, type Backup, type Report } from "@/lib/duplicates-api";
import { useToast } from "@/hooks/use-toast";
import { StatusBadge } from "./badges";

interface Props {
  report: Report;
  backup: Backup;
  backupBusy: boolean;
  onBackup: () => void;
  token: { reviewToken: string; expiresAt: string } | null;
  onReview: () => void;
  reviewing: boolean;
  onBulk: () => void;
  bulking: boolean;
}

export function ReviewPanel({ report, backup, backupBusy, onBackup, token, onReview, reviewing, onBulk, bulking }: Props) {
  const [ack, setAck] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const { toast } = useToast();
  const ready = report.status === "ready";
  const expired = ready && !!report.expiresAt && new Date(report.expiresAt).getTime() < Date.now();
  const tokenValid = !!token && new Date(token.expiresAt).getTime() > Date.now();
  const backupOk = backup.status === "verified";
  const running = backupBusy || backup.status === "running";
  const eligible = report.groups.filter((g) => g.eligibleHigh);

  const bulkBlock = !ready ? "Dry run is not ready." : expired ? "Dry run expired; generate a new one."
    : !tokenValid ? "Confirm review of this dry run first."
    : !backupOk ? "Backup is not verified."
    : eligible.length === 0 ? "No wholly HIGH, identity-confirmed, conflict-free groups in this dry run." : null;

  return (
    <Card>
      <CardHeader className="pb-3"><CardTitle className="text-base">Dry run</CardTitle></CardHeader>
      <CardContent className="space-y-4 text-sm">
        {report.status === "planning" && (
          <div role="status" className="rounded border border-amber-200 bg-amber-50 p-2 text-xs text-amber-900">
            Planning (read-only): {report.processedGroupCount ?? 0} of {report.groups.length} groups checked. Actions unlock when it's ready.
          </div>
        )}
        {report.status === "failed" && (
          <div role="alert" className="rounded border border-red-200 bg-red-50 p-2 text-xs text-red-800">Dry run failed: {report.error ?? "unknown error"}. Start a new dry run.</div>
        )}
        {ready && <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
          <dt className="text-muted-foreground">Created</dt><dd>{format(new Date(report.createdAt), "MMM d, h:mm a")}</dd>
          <dt className="text-muted-foreground">Expires</dt><dd className={expired ? "text-red-700 font-medium" : ""}>{format(new Date(report.expiresAt), "MMM d, h:mm a")}{expired && " (stale)"}</dd>
          <dt className="text-muted-foreground">Fingerprint</dt><dd className="font-mono truncate" title={report.fingerprint}>{report.fingerprint.slice(0, 16)}</dd>
        </dl>}
        <Button variant="outline" size="sm" className="w-full" disabled={!ready} data-testid="button-download-csv"
          onClick={() => downloadReportCsv(report.id).catch((e) => toast({ title: "Download failed", description: (e as Error).message, variant: "destructive" }))}>
          <Download className="h-4 w-4 mr-2" />Download dry-run CSV
        </Button>

        <section className="border-t pt-3 space-y-2" aria-live="polite">
          <div className="flex items-center justify-between"><p className="font-medium">1. Backup</p><StatusBadge value={running ? "running" : backup.status} /></div>
          {backup.detail && <p className="text-xs text-muted-foreground">{backup.detail}</p>}
          {backup.reference && <p className="text-xs">Reference: <span className="font-mono break-all">{backup.reference}</span></p>}
          {backup.verifiedAt && <p className="text-xs text-emerald-700">Verified {format(new Date(backup.verifiedAt), "MMM d, h:mm a")}</p>}
          {!backupOk && (
            <Button size="sm" variant="outline" className="w-full" disabled={!ready || running || expired} onClick={onBackup} data-testid="button-backup">
              <DatabaseBackup className="h-4 w-4 mr-2" />{running ? "Backing up and rehearsing restore…" : backup.status === "failed" ? "Retry backup" : "Create verified backup"}
            </Button>
          )}
        </section>

        <section className="border-t pt-3 space-y-2">
          <p className="font-medium">2. Review</p>
          <label className="flex items-start gap-2 text-xs">
            <Checkbox checked={ack} onCheckedChange={(v) => setAck(v === true)} data-testid="checkbox-ack" />
            I reviewed every group, conflict and blocker in this dry run.
          </label>
          <Button size="sm" className="w-full" disabled={!ready || !ack || reviewing || expired} onClick={onReview} data-testid="button-confirm-review">
            {reviewing ? "Confirming…" : tokenValid ? "Re-confirm review" : "Confirm review"}
          </Button>
          {tokenValid && <p className="text-xs text-emerald-700">Review valid until {format(new Date(token!.expiresAt), "h:mm a")} (this browser tab only)</p>}
        </section>

        <section className="border-t pt-3 space-y-2">
          <p className="font-medium">3. Merge all HIGH <span className="text-muted-foreground font-normal">({eligible.length} eligible)</span></p>
          <Button variant="destructive" size="sm" className="w-full" disabled={!!bulkBlock || bulking} onClick={() => setConfirm(true)} data-testid="button-merge-high">
            <ShieldAlert className="h-4 w-4 mr-2" />{bulking ? "Starting…" : "Merge eligible HIGH groups"}
          </Button>
          {bulkBlock && <p className="text-xs text-muted-foreground">{bulkBlock}</p>}
        </section>
      </CardContent>
      <AlertDialog open={confirm} onOpenChange={setConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Merge {eligible.length} HIGH groups?</AlertDialogTitle>
            <AlertDialogDescription>Groups: {eligible.map((g) => g.group).join(", ")}. Each gate is updated and read back before any local archive. Failed groups stay unarchived and are listed for recovery. The database cannot roll back remote gate changes.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={onBulk} data-testid="button-confirm-merge-high">Start merges</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}
