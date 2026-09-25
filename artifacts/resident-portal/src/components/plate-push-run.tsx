import { useState } from "react";
import { failedPlateRowKeys, type PlateRun } from "@/lib/plate-push";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

export function PlatePushRun({ run, onCancel, onRetry, busy }: {
  run: PlateRun; onCancel: () => void; onRetry: (keys: string[]) => void; busy: boolean;
}) {
  const [page, setPage] = useState(0);
  const failed = failedPlateRowKeys(run);
  const maxPage = Math.max(0, Math.ceil(run.results.length / 25) - 1);
  const currentPage = Math.min(page, maxPage);
  return <section className="rounded-lg border bg-card p-5 space-y-4" data-testid="plate-run">
    <div className="flex flex-wrap justify-between gap-3">
      <div><h2 className="font-semibold">Latest plate-only run <Badge variant="outline">{run.status}</Badge></h2>
        <p className="text-xs text-muted-foreground">{new Date(run.startedAt).toLocaleString()} · {run.id}</p></div>
      {run.status === "running" ? <Button data-testid="cancel-plate-run" variant="destructive" disabled={busy || run.cancelRequested} onClick={onCancel}>{run.cancelRequested ? "Cancellation requested" : "Cancel remaining work"}</Button>
        : <Button data-testid="retry-failed-plates" variant="outline" disabled={busy || failed.length === 0} onClick={() => onRetry(failed)}>Preview failed rows only ({failed.length})</Button>}
    </div>
    <p role="status" data-testid="plate-run-counts" className="text-sm">{run.completed} / {run.total} site records processed · {run.added} plates added · {run.alreadyPresent} plates already present · {run.failed} failed site records</p>
    <p className="text-xs text-muted-foreground">Cancellation does not roll back additions; an in-flight operation may finish. Plate completion is not a full resident sync. Reloading restores the latest saved results.</p>
    <Table><TableHeader><TableRow><TableHead>Resident ID</TableHead><TableHead>Site</TableHead><TableHead>Result</TableHead><TableHead>Added / already present</TableHead><TableHead>Error</TableHead></TableRow></TableHeader>
      <TableBody>{run.results.slice(currentPage * 25, (currentPage + 1) * 25).map(row => <TableRow key={row.rowKey} data-testid={`result-plate-${row.rowKey}`}><TableCell>{row.residentId}</TableCell><TableCell>{row.siteLabel}</TableCell><TableCell>{row.status === "succeeded" ? "Success" : row.status}</TableCell><TableCell>{row.added} / {row.alreadyPresent}</TableCell><TableCell className="max-w-md whitespace-normal">{row.error ?? "—"}</TableCell></TableRow>)}</TableBody>
    </Table>
    <div className="flex items-center gap-3 text-sm"><Button data-testid="results-previous" variant="outline" size="sm" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>Previous</Button>
      <span>Results page {currentPage + 1} / {maxPage + 1}</span><Button data-testid="results-next" variant="outline" size="sm" disabled={currentPage >= maxPage} onClick={() => setPage(currentPage + 1)}>Next</Button></div>
  </section>;
}