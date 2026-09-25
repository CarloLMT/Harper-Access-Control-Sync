import { format } from "date-fns";
import { RotateCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useState } from "react";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { RETRYABLE } from "@/lib/duplicates-api";
import { useAudit, useOperation, useRecovery, useRetry } from "@/hooks/use-duplicates";
import { useToast } from "@/hooks/use-toast";
import { StatusBadge } from "./badges";

const PHASES = ["preflight", "backup", "remote", "local_commit", "done"];

export function OperationStatus({ id, reportId }: { id: string; reportId: string }) {
  const op = useOperation(id);
  const retry = useRetry(reportId);
  const recovery = useRecovery(reportId);
  const [recReason, setRecReason] = useState("");
  const [recAck, setRecAck] = useState(false);
  const [auditOpen, setAuditOpen] = useState(false);
  const audit = useAudit(id, auditOpen);
  const { toast } = useToast();
  if (op.isLoading) return <Skeleton className="h-16" />;
  if (op.isError || !op.data) return (
    <div className="rounded border border-red-200 bg-red-50 p-3 text-sm text-red-800 flex justify-between items-center gap-2">
      Operation {id.slice(0, 10)}: {(op.error as Error)?.message ?? "not found"}<Button size="sm" variant="outline" onClick={() => op.refetch()}>Reload</Button>
    </div>
  );
  const o = op.data;
  const canRetry = RETRYABLE.has(o.status);
  const phaseIdx = PHASES.indexOf(o.phase ?? "");
  return (
    <div className="rounded-md border p-3 text-sm space-y-2" data-testid={`card-operation-${o.id}`} aria-live="polite">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">Group {o.group}</span>
        <StatusBadge value={o.status} />
        <span className="font-mono text-xs text-muted-foreground" title={o.id}>{o.id.slice(0, 10)}</span>
        <span className="ml-auto text-xs text-muted-foreground">updated {format(new Date(o.updatedAt), "MMM d, h:mm:ss a")}</span>
      </div>
      <ol className="flex flex-wrap gap-1 text-[11px]" aria-label="Operation phase">
        {PHASES.map((p, i) => (
          <li key={p} className={`rounded px-1.5 py-0.5 border ${i === phaseIdx ? "border-primary text-primary font-medium" : i < phaseIdx ? "bg-muted text-muted-foreground" : "text-muted-foreground/60"}`}>{p.replace("_", " ")}</li>
        ))}
      </ol>
      {o.error && <p className="text-red-700 text-xs">{o.error}</p>}
      <p className="text-xs">Backup reference: {o.backupReference ? <span className="font-mono">{o.backupReference}</span> : <span className="text-amber-700">none recorded</span>}</p>
      {o.remoteOutcomes.length > 0 && (
        <table className="w-full text-xs">
          <thead><tr className="text-left text-muted-foreground"><th className="font-normal">Site</th><th className="font-normal">Remote user</th><th className="font-normal">Readback</th><th className="font-normal">Detail</th></tr></thead>
          <tbody>
            {o.remoteOutcomes.map((r, i) => (
              <tr key={i} className="border-t align-top"><td className="py-1">{r.siteId}</td><td className="font-mono">{r.remoteUserId}</td><td><StatusBadge value={r.status} /></td><td>{r.detail}</td></tr>
            ))}
          </tbody>
        </table>
      )}
      {o.remoteSteps && o.remoteSteps.length > 0 && (
        <details><summary className="cursor-pointer text-xs">Remote request log ({o.remoteSteps.length})</summary>
          <p className="text-[11px] text-muted-foreground mt-1">"returned" means the request came back. It does not mean gate access is confirmed; only readback "confirmed" above does.</p>
          <ul className="text-[11px] font-mono mt-1 space-y-0.5">{o.remoteSteps.map((st, i) => <li key={i}>{format(new Date(st.at), "h:mm:ss a")} site {st.siteId} {st.step} {st.phase}</li>)}</ul>
        </details>
      )}
      {o.status === "blocked" && <p className="text-xs text-muted-foreground">Blocked before any remote write. Resolve the listed issue, run a new dry run, and execute again.</p>}
      <div className="flex flex-wrap gap-2">
      <Button size="sm" variant="ghost" onClick={() => setAuditOpen(true)} data-testid={`button-audit-${o.id}`}>View protected audit</Button>
      {canRetry && (
        <Button size="sm" variant="outline" disabled={retry.isPending} data-testid={`button-retry-${o.id}`}
          onClick={() => retry.mutate(o.id, { onError: (e) => toast({ title: "Retry failed", description: (e as Error).message, variant: "destructive" }) })}>
          <RotateCw className="h-3.5 w-3.5 mr-1" />{retry.isPending ? "Re-reading remote state…" : "Retry with fresh readback"}
        </Button>
      )}
      </div>
      {o.status === "needs_recovery" && (
        <div className="rounded border border-amber-200 bg-amber-50 p-2 space-y-2 text-xs">
          <p className="font-medium">Abandon this merge</p>
          <p>Use this if retrying isn't safe. Nobody is archived, locks are released and provenance is kept. Gate changes already made are <b>not</b> undone; check them yourself first.</p>
          <label className="flex items-start gap-2"><Checkbox checked={recAck} onCheckedChange={(v) => setRecAck(v === true)} data-testid={`checkbox-recovery-${o.id}`} />I independently reviewed the current state on every affected gate.</label>
          <Textarea rows={2} placeholder="Reason (required)" value={recReason} onChange={(e) => setRecReason(e.target.value)} aria-label="Recovery reason" data-testid={`input-recovery-${o.id}`} />
          <Button size="sm" variant="outline" disabled={!recAck || !recReason.trim() || recovery.isPending} data-testid={`button-recovery-${o.id}`}
            onClick={() => recovery.mutate({ id: o.id, reason: recReason.trim() }, {
              onSuccess: () => toast({ title: "Recovery recorded", description: "Make corrections, then create a new dry run." }),
              onError: (e) => toast({ title: "Recovery rejected", description: (e as Error).message, variant: "destructive" }),
            })}>{recovery.isPending ? "Recording…" : "Acknowledge and abandon"}</Button>
        </div>
      )}
      <Dialog open={auditOpen} onOpenChange={setAuditOpen}>
        <DialogContent className="max-w-3xl max-h-[85dvh] overflow-y-auto">
          <DialogHeader><DialogTitle>Protected audit, group {o.group}</DialogTitle><DialogDescription>Staff only. Contains before/after resident data. Do not copy it into tickets or logs.</DialogDescription></DialogHeader>
          {audit.isLoading ? <Skeleton className="h-40" /> : audit.isError ? <p className="text-sm text-red-700">{(audit.error as Error).message}</p>
            : <pre className="text-[11px] bg-muted p-2 rounded overflow-x-auto">{JSON.stringify(audit.data, null, 2)}</pre>}
        </DialogContent>
      </Dialog>
    </div>
  );
}
