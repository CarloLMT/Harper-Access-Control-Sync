import { AlertTriangle, Ban, Crown, ShieldCheck, ShieldQuestion } from "lucide-react";
import type { ReportGroup, ResidentProfile } from "@/lib/duplicates-api";
import { ConfidenceBadge, StatusBadge } from "./badges";

const HIDDEN = new Set(["id"]);
const label = (k: string) => k.replace(/([A-Z])/g, " $1").replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
const show = (v: unknown): string => v == null || v === "" ? "" : Array.isArray(v) ? v.map(show).join(", ") : typeof v === "object" ? JSON.stringify(v) : String(v);

function Profile({ r, isPrimary, keys }: { r: ResidentProfile; isPrimary: boolean; keys: string[] }) {
  return (
    <div className={`rounded-lg border p-3 min-w-[240px] flex-1 ${isPrimary ? "border-primary ring-1 ring-primary/30 bg-primary/5" : "bg-card"}`} data-testid={`card-resident-${r.id}`}>
      <div className="flex items-center justify-between mb-2">
        <span className="font-mono text-sm font-semibold">#{r.id}</span>
        {isPrimary ? <span className="text-xs font-medium text-primary flex items-center gap-1"><Crown className="h-3.5 w-3.5" />Recommended primary</span> : <span className="text-xs text-muted-foreground">Secondary</span>}
      </div>
      <dl className="text-xs space-y-1">
        {keys.map((k) => (
          <div key={k} className="grid grid-cols-[110px_1fr] gap-2">
            <dt className="text-muted-foreground">{label(k)}</dt>
            <dd className="break-words">{show(r[k]) || <span className="text-muted-foreground/60">blank</span>}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

export function GroupCompare({ g }: { g: ReportGroup }) {
  const keys = Array.from(new Set(g.residents.flatMap((r) => Object.keys(r)))).filter((k) => !HIDDEN.has(k));
  const reportedIds = new Set(g.residents.map((r) => r.id));
  const missing = g.rows.filter((r) => !reportedIds.has(r.id));
  const byCat = g.moves.reduce<Record<string, number>>((a, m) => ((a[m.category] = (a[m.category] ?? 0) + 1), a), {});
  const mixed = new Set(g.rows.map((r) => r.confidence.toUpperCase())).size > 1;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <ConfidenceBadge value={g.confidence} />
        {mixed && <span className="text-xs text-amber-700">Mixed row confidence: {g.rows.map((r) => `#${r.id} ${r.confidence}`).join(", ")}</span>}
        {g.identityConfirmed
          ? <span className="flex items-center gap-1 text-emerald-700 text-xs"><ShieldCheck className="h-3.5 w-3.5" />Identity confirmed</span>
          : <span className="flex items-center gap-1 text-amber-700 text-xs"><ShieldQuestion className="h-3.5 w-3.5" />Identity not confirmed</span>}
        {g.eligibleHigh ? <span className="text-xs text-emerald-700">Eligible for HIGH bulk</span> : <span className="text-xs text-muted-foreground">Requires individual review</span>}
      </div>

      <div className="rounded-md bg-muted/60 p-3 text-sm" data-testid={`text-rationale-${g.group}`}>
        <p className="font-medium mb-1">{g.primaryId == null ? "No automatic primary" : `Primary #${g.primaryId}`}</p>
        <p className="text-muted-foreground">{g.rationale || "No rationale supplied."}</p>
      </div>

      {missing.length > 0 && (
        <div className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800">
          <Ban className="h-4 w-4 inline mr-1" />Uploaded IDs not found or changed: {missing.map((m) => `#${m.id}`).join(", ")}
        </div>
      )}

      <div className="flex gap-3 overflow-x-auto pb-2">
        {g.residents.map((r) => <Profile key={r.id} r={r} isPrimary={r.id === g.primaryId} keys={keys} />)}
      </div>

      <div className="grid gap-3 md:grid-cols-2">
        <section>
          <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-2">Credential and record moves</h4>
          {Object.keys(byCat).length === 0 ? <p className="text-sm text-muted-foreground">No moves planned.</p> : (
            <ul className="flex flex-wrap gap-1.5">
              {Object.entries(byCat).map(([c, n]) => <li key={c} className="rounded border px-2 py-0.5 text-xs"><span className="font-medium">{label(c)}</span> <span className="font-mono">{n}</span></li>)}
            </ul>
          )}
        </section>
        <section>
          <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-2">Gate sites (planned vs remote readback)</h4>
          {g.sites.length === 0 ? <p className="text-sm text-muted-foreground">No site evidence returned.</p> : (
            <ul className="space-y-1.5">
              {g.sites.map((s) => (
                <li key={String(s.siteId)} className="text-xs rounded border p-2">
                  <div className="flex items-center justify-between gap-2"><span className="font-medium">{s.name}</span><StatusBadge value={s.status} /></div>
                  <div className="text-muted-foreground mt-1">{s.accounts.length ? s.accounts.map((a) => `#${a.residentId} → ${a.remoteUserId ?? "no remote user"}`).join("; ") : "No linked accounts"}</div>
                  {s.detail && <div className="mt-1">{s.detail}</div>}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      {(g.conflicts.length > 0 || g.blockers.length > 0) && (
        <div className="grid gap-3 md:grid-cols-2">
          {g.conflicts.length > 0 && <IssueList title="Conflicts needing manual resolution" items={g.conflicts} tone="amber" />}
          {g.blockers.length > 0 && <IssueList title="Blockers" items={g.blockers} tone="red" />}
        </div>
      )}
    </div>
  );
}

function IssueList({ title, items, tone }: { title: string; items: string[]; tone: "amber" | "red" }) {
  const c = tone === "red" ? "border-red-200 bg-red-50 text-red-800" : "border-amber-200 bg-amber-50 text-amber-900";
  return (
    <div className={`rounded-md border p-3 text-sm ${c}`}>
      <p className="font-medium flex items-center gap-1 mb-1"><AlertTriangle className="h-4 w-4" />{title}</p>
      <ul className="list-disc pl-5 space-y-0.5">{items.map((x, i) => <li key={i}>{x}</li>)}</ul>
    </div>
  );
}
