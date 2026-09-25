import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

export function ConfidenceBadge({ value }: { value: string }) {
  const v = value.toUpperCase();
  const cls = v === "HIGH" ? "bg-emerald-100 text-emerald-800 border-emerald-200"
    : v === "MEDIUM" ? "bg-amber-100 text-amber-800 border-amber-200"
    : v === "LOW" ? "bg-slate-100 text-slate-700 border-slate-200"
    : "bg-orange-100 text-orange-800 border-orange-200";
  return <Badge variant="outline" className={cls}>{v || "UNKNOWN"}</Badge>;
}

const tone = (s: string) => {
  const v = s.toLowerCase();
  if (/(complete|success|ok|verified|confirmed|ready)/.test(v)) return "bg-emerald-100 text-emerald-800 border-emerald-200";
  if (/(block|fail|error|recovery|unsupported|conflict)/.test(v)) return "bg-red-100 text-red-800 border-red-200";
  if (/(pending|running|queued|progress|unknown|incomplete|missing)/.test(v)) return "bg-amber-100 text-amber-800 border-amber-200";
  return "bg-slate-100 text-slate-700 border-slate-200";
};

export function StatusBadge({ value, className }: { value: string | null | undefined; className?: string }) {
  const s = value || "unknown";
  return <Badge variant="outline" className={cn(tone(s), className)} data-testid="status-badge">{s.replace(/_/g, " ")}</Badge>;
}
