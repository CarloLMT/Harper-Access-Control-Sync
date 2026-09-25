import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { isDecided, type DispositionAction, type ReportGroup, type Resolution } from "@/lib/duplicates-api";
import { useDisposition } from "@/hooks/use-duplicates";
import { useToast } from "@/hooks/use-toast";

interface Props {
  g: ReportGroup;
  batchId: string;
  batchDisposition: string | null | undefined;
  overridePrimary: number | undefined;
  onOverride: (id: number | undefined) => void;
  resolution: Resolution | undefined;
  onResolution: (r: Resolution | undefined) => void;
  onMerge: () => void;
  mergeDisabledReason: string | null;
  merging: boolean;
}

const fieldConflicts = (g: ReportGroup) =>
  g.conflicts.map((c) => /^FIELD:([a-z_]+):/.exec(c)?.[1]).filter((x): x is string => !!x);

export function GroupActions(p: Props) {
  const { g } = p;
  const [reason, setReason] = useState("");
  const disp = useDisposition(p.batchId);
  const { toast } = useToast();
  const ids = g.rows.map((r) => r.id);
  const decided = isDecided(p.batchDisposition);
  const conflictFields = Array.from(new Set([...fieldConflicts(g), ...(p.resolution?.retainPrimaryFields ?? [])]));
  const identityBlocked = g.blockers.some((b) => b.startsWith("IDENTITY_REVIEW")) || p.resolution?.identityConfirmed;
  const pinBlocked = g.blockers.some((b) => b.startsWith("MULTIPLE_PINS"));
  const res = p.resolution ?? { reason: "" };
  const setRes = (patch: Partial<Resolution>) => {
    const next = { ...res, ...patch };
    const empty = !next.identityConfirmed && !(next.retainPrimaryFields?.length) && !next.reason.trim();
    p.onResolution(empty ? undefined : next);
  };

  const decide = (action: DispositionAction) =>
    disp.mutate({ group: g.group, action, reason: reason.trim() }, {
      onSuccess: () => { toast({ title: action === "review" ? `Group ${g.group} reopened for review` : `Group ${g.group} marked ${action.replace(/_/g, " ")}`, description: "Run a new dry run to reflect this decision." }); setReason(""); },
      onError: (e) => toast({ title: "Could not save decision", description: (e as Error).message, variant: "destructive" }),
    });

  return (
    <div className="space-y-5 border-t pt-4">
      <section className="space-y-3" aria-labelledby={`res-${g.group}`}>
        <h4 id={`res-${g.group}`} className="text-sm font-semibold">Manual resolution <span className="font-normal text-muted-foreground">(applied on next dry run)</span></h4>
        <div>
          <Label htmlFor={`primary-${g.group}`}>Primary profile</Label>
          <Select value={p.overridePrimary ? String(p.overridePrimary) : "auto"} onValueChange={(v) => p.onOverride(v === "auto" ? undefined : Number(v))}>
            <SelectTrigger id={`primary-${g.group}`} data-testid={`select-primary-${g.group}`}><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="auto">Use recommendation{g.primaryId ? ` (#${g.primaryId})` : " (none)"}</SelectItem>
              {ids.map((id) => <SelectItem key={id} value={String(id)}>#{id}</SelectItem>)}
            </SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground mt-1">A manual primary removes the group from HIGH bulk.</p>
        </div>
        {identityBlocked && (
          <label className="flex items-start gap-2 text-sm">
            <Checkbox checked={!!res.identityConfirmed} onCheckedChange={(v) => setRes({ identityConfirmed: v === true })} data-testid={`checkbox-identity-${g.group}`} />
            I confirmed these profiles are the same person using evidence outside the uploaded list.
          </label>
        )}
        {conflictFields.length > 0 && (
          <fieldset className="space-y-1">
            <legend className="text-sm mb-1">Keep the primary value for these conflicting fields (alternatives stay in protected provenance):</legend>
            <div className="flex flex-wrap gap-3">
              {conflictFields.map((f) => (
                <label key={f} className="flex items-center gap-1.5 text-xs">
                  <Checkbox checked={!!res.retainPrimaryFields?.includes(f)} data-testid={`checkbox-retain-${g.group}-${f}`}
                    onCheckedChange={(v) => setRes({ retainPrimaryFields: v === true ? [...(res.retainPrimaryFields ?? []), f] : (res.retainPrimaryFields ?? []).filter((x) => x !== f) })} />
                  <span className="font-mono">{f}</span>
                </label>
              ))}
            </div>
          </fieldset>
        )}
        {pinBlocked && <p className="text-xs rounded border border-red-200 bg-red-50 text-red-800 p-2">This group holds different PINs. Each PIN is kept; none can be discarded to get past this. The group stays blocked until the controller supports more than one PIN per account.</p>}
        {(identityBlocked || conflictFields.length > 0) && (
          <div>
            <Label htmlFor={`resreason-${g.group}`}>Resolution reason (required)</Label>
            <Textarea id={`resreason-${g.group}`} rows={2} value={res.reason} onChange={(e) => setRes({ reason: e.target.value })} data-testid={`input-resolution-reason-${g.group}`} />
            {p.resolution && !p.resolution.reason.trim() && <p className="text-xs text-red-700 mt-1">A reason is required or the dry run will be rejected.</p>}
          </div>
        )}
      </section>

      <section className="space-y-2 border-t pt-4">
        <h4 className="text-sm font-semibold">Decision</h4>
        {decided && <p className="text-xs text-amber-700">Currently marked <b>{p.batchDisposition?.replace(/_/g, " ")}</b>. Reopen to make it mergeable again (this also clears a different-person record).</p>}
        <Label htmlFor={`reason-${g.group}`}>Decision reason (required)</Label>
        <Textarea id={`reason-${g.group}`} value={reason} onChange={(e) => setReason(e.target.value)} rows={2} data-testid={`input-reason-${g.group}`} />
        <div className="flex flex-wrap gap-2">
          <Button onClick={p.onMerge} disabled={!!p.mergeDisabledReason || p.merging} data-testid={`button-merge-${g.group}`}>{p.merging ? "Starting…" : "Merge this group"}</Button>
          {!decided ? (
            <>
              <Button variant="outline" disabled={!reason.trim() || disp.isPending} onClick={() => decide("skip")} data-testid={`button-skip-${g.group}`}>Skip</Button>
              <Button variant="outline" disabled={!reason.trim() || disp.isPending} onClick={() => decide("not_duplicate")} data-testid={`button-notdup-${g.group}`}>Different people</Button>
            </>
          ) : (
            <Button variant="outline" disabled={!reason.trim() || disp.isPending} onClick={() => decide("review")} data-testid={`button-reopen-${g.group}`}>Reopen for review</Button>
          )}
        </div>
        {p.mergeDisabledReason && <p className="text-xs text-muted-foreground" role="note">Merge unavailable: {p.mergeDisabledReason}</p>}
      </section>
    </div>
  );
}
