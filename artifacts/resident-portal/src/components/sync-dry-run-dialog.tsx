import { useEffect, useRef, useState } from "react";
import { dryRunResidentSync, type DryRunResult } from "@workspace/api-client-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { CheckCircle2, AlertTriangle, XCircle, Loader2 } from "lucide-react";

type Verdict = DryRunResult["verdict"];

const VERDICT: Record<Verdict, { label: string; className: string; Icon: typeof CheckCircle2 }> = {
  would_sync: { label: "Would sync", className: "bg-emerald-100 text-emerald-800 border-emerald-200", Icon: CheckCircle2 },
  would_fail: { label: "Would fail", className: "bg-amber-100 text-amber-800 border-amber-200", Icon: AlertTriangle },
  blocked: { label: "Blocked", className: "bg-red-100 text-red-800 border-red-200", Icon: XCircle },
};

function VerdictBadge({ verdict }: { verdict: Verdict }) {
  const { label, className, Icon } = VERDICT[verdict];
  return (
    <Badge variant="outline" className={`gap-1 ${className}`}>
      <Icon className="h-3 w-3" /> {label}
    </Badge>
  );
}

type Row = DryRunResult | { residentId: number; error: string };

/**
 * Simulates a gate sync for one or more residents. Gates are read but nothing
 * is written to the gates or the portal. Residents run one at a time.
 */
export function SyncDryRunDialog({
  residentIds,
  open,
  onOpenChange,
}: {
  residentIds: number[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [rows, setRows] = useState<Row[]>([]);
  const [running, setRunning] = useState(false);
  const runId = useRef(0);

  useEffect(() => {
    if (!open || residentIds.length === 0) return;
    const id = ++runId.current;
    setRows([]);
    setRunning(true);
    void (async () => {
      for (const residentId of residentIds) {
        if (runId.current !== id) return;
        let row: Row;
        try {
          row = await dryRunResidentSync(residentId);
        } catch (err) {
          row = { residentId, error: err instanceof Error ? err.message : "Dry run failed" };
        }
        if (runId.current !== id) return;
        setRows((prev) => [...prev, row]);
      }
      if (runId.current === id) setRunning(false);
    })();
    return () => { runId.current++; };
  }, [open, residentIds]);

  const counts = rows.reduce<Record<string, number>>((acc, r) => {
    const key = "error" in r ? "blocked" : r.verdict;
    acc[key] = (acc[key] ?? 0) + 1;
    return acc;
  }, {});

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Sync dry run</DialogTitle>
          <DialogDescription>
            Reads the gates and shows what a sync would do. Nothing is changed on the gates or in the portal.
          </DialogDescription>
        </DialogHeader>

        {residentIds.length > 1 && (
          <div className="space-y-2">
            <Progress value={(rows.length / residentIds.length) * 100} />
            <p className="text-xs text-muted-foreground">
              {rows.length} of {residentIds.length} checked
              {counts.would_sync ? ` · ${counts.would_sync} would sync` : ""}
              {counts.would_fail ? ` · ${counts.would_fail} would fail` : ""}
              {counts.blocked ? ` · ${counts.blocked} blocked` : ""}
            </p>
          </div>
        )}

        <div className="space-y-3">
          {rows.map((row) => (
            <div key={row.residentId} className="rounded-md border p-3 space-y-2" data-testid={`dry-run-${row.residentId}`}>
              {"error" in row ? (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-medium">Resident #{row.residentId}</span>
                  <span className="text-xs text-red-700">{row.error}</span>
                </div>
              ) : (
                <>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-medium">{row.residentName}</span>
                    <VerdictBadge verdict={row.verdict} />
                  </div>
                  {row.siteResults.length === 0 && <p className="text-xs text-red-700">{row.message}</p>}
                  {row.siteResults.map((site) => (
                    <div key={site.siteId} className="rounded bg-muted/40 px-3 py-2 text-xs space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium">{site.siteName}</span>
                        <VerdictBadge verdict={site.verdict} />
                      </div>
                      {site.problems.map((p) => (
                        <p key={p} className="text-red-700">✕ {p}</p>
                      ))}
                      {site.warnings.map((w) => (
                        <p key={w} className="text-amber-700">⚠ {w}</p>
                      ))}
                      {site.actions.map((a) => (
                        <p key={a} className="text-foreground">• {a}</p>
                      ))}
                      {site.notChecked.map((n) => (
                        <p key={n} className="text-muted-foreground">Not checked: {n}</p>
                      ))}
                    </div>
                  ))}
                </>
              )}
            </div>
          ))}
          {running && (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> Reading gates…
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
