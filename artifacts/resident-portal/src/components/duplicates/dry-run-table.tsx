import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { ReportGroup } from "@/lib/duplicates-api";
import { ConfidenceBadge } from "./badges";

export function DryRunTable({ groups, onOpen }: { groups: ReportGroup[]; onOpen: (g: string) => void }) {
  return (
    <div className="rounded-md border overflow-x-auto">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Group</TableHead><TableHead>Confidence</TableHead><TableHead>Primary</TableHead>
            <TableHead>Secondaries</TableHead><TableHead className="text-right">Moves</TableHead><TableHead className="text-right">Sites</TableHead>
            <TableHead className="text-right">Conflicts</TableHead><TableHead className="text-right">Blockers</TableHead><TableHead>Decision</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {groups.map((g) => (
            <TableRow key={g.group} className="cursor-pointer" onClick={() => onOpen(g.group)} data-testid={`row-group-${g.group}`}>
              <TableCell><button className="font-medium underline-offset-2 hover:underline" onClick={(e) => { e.stopPropagation(); onOpen(g.group); }}>{g.group}</button></TableCell>
              <TableCell><ConfidenceBadge value={g.confidence} /></TableCell>
              <TableCell className="font-mono">{g.primaryId ?? <span className="text-red-700">blocked</span>}</TableCell>
              <TableCell className="font-mono text-xs">{g.secondaryIds.join(", ") || "none"}</TableCell>
              <TableCell className="text-right font-mono">{g.moves.length}</TableCell>
              <TableCell className="text-right font-mono">{g.sites.length}</TableCell>
              <TableCell className={`text-right font-mono ${g.conflicts.length ? "text-amber-700 font-semibold" : ""}`}>{g.conflicts.length}</TableCell>
              <TableCell className={`text-right font-mono ${g.blockers.length ? "text-red-700 font-semibold" : ""}`}>{g.blockers.length}</TableCell>
              <TableCell className="text-xs">{g.disposition && g.disposition !== "review" ? g.disposition.replace(/_/g, " ") : g.eligibleHigh ? "HIGH eligible" : "needs review"}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
