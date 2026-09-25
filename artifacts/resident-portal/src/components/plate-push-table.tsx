import type { PlateRow } from "@/lib/plate-push";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

export function PlatePushTable({ rows, selected, onToggle, disabled }: {
  rows: PlateRow[]; selected: Set<string>; onToggle: (key: string) => void; disabled: boolean;
}) {
  return <Table>
    <TableHeader><TableRow>
      <TableHead>Select</TableHead><TableHead>Resident</TableHead><TableHead>Site / batch</TableHead>
      <TableHead>Current DB plates · write source</TableHead><TableHead>CSV references</TableHead><TableHead>Safety / reason</TableHead>
    </TableRow></TableHeader>
    <TableBody>{rows.map(row => <TableRow key={row.rowKey} data-testid={`row-plate-${row.rowKey}`}>
      <TableCell><Checkbox data-testid={`select-plate-${row.rowKey}`} aria-label={`Select resident ${row.residentId}, ${row.siteLabel}`}
        checked={selected.has(row.rowKey)} disabled={disabled || !row.eligible} onCheckedChange={() => onToggle(row.rowKey)} /></TableCell>
      <TableCell className="min-w-40"><div className="font-medium">{row.currentName ?? row.csvName}</div><div className="text-xs text-muted-foreground">ID {row.residentId}</div>
        {row.currentName === null && <Badge variant="destructive">Missing DB resident</Badge>}
        {row.archived && <Badge variant="destructive">Archived</Badge>}
      </TableCell>
      <TableCell><div>{row.siteLabel}</div><Badge variant="outline">{row.batch}</Badge></TableCell>
      <TableCell className="font-mono text-xs">{row.currentPlates.join(", ") || "No current DB plates"}</TableCell>
      <TableCell className="min-w-44 text-xs"><div>{row.csvName}</div><div className="font-mono">{row.csvPlates.join(", ") || "No CSV plates"}</div>
        {row.hasBadPlate && <Badge variant="destructive">CSV bad-plate flag</Badge>}
        {JSON.stringify([...row.currentPlates].sort()) !== JSON.stringify([...row.csvPlates].sort()) && <div className="text-muted-foreground">CSV / DB plates differ</div>}
      </TableCell>
      <TableCell className="min-w-56 max-w-sm text-xs"><Badge variant={row.eligible ? "secondary" : "destructive"}>{row.eligible ? "Eligible for preview" : "Blocked"}</Badge>
        {row.blockedReasons.map((reason, i) => <div key={i} className="mt-1">{reason}</div>)}<div className="mt-2 text-muted-foreground">CSV reason: {row.reason || "None"}</div>
      </TableCell>
    </TableRow>)}</TableBody>
  </Table>;
}