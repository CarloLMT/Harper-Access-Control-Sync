import { useState, useEffect, useCallback } from "react";
import { Link } from "wouter";
import { format, subDays } from "date-fns";
import {
  useGetGateActivityReport,
  useGetPeakUsageReport,
  useGetCredentialBreakdownReport,
  useGetResidentHistoryReport,
  useGetAnomalyReport,
  useListSites,
} from "@workspace/api-client-react";
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
} from "recharts";
import { Layout } from "@/components/layout";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Download,
  ChevronLeft,
  ChevronRight,
  AlertTriangle,
  Clock,
  Ban,
  BarChart3,
  Printer,
} from "lucide-react";

const CREDENTIAL_COLORS = ["#6366f1", "#0ea5e9", "#22c55e", "#f59e0b", "#8b5cf6"];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const HOURS = Array.from({ length: 24 }, (_, i) =>
  i === 0 ? "12am" : i < 12 ? `${i}am` : i === 12 ? "12pm" : `${i - 12}pm`,
);

function useQueryState(key: string, defaultValue: string): [string, (v: string) => void] {
  const [value, setValue] = useState(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get(key) ?? defaultValue;
  });

  const update = useCallback(
    (v: string) => {
      setValue(v);
      const params = new URLSearchParams(window.location.search);
      if (v === defaultValue) {
        params.delete(key);
      } else {
        params.set(key, v);
      }
      const qs = params.toString();
      window.history.replaceState(null, "", `${window.location.pathname}${qs ? "?" + qs : ""}`);
    },
    [key, defaultValue],
  );

  return [value, update];
}

// Encode a single CSV cell per RFC 4180: wrap in double quotes, escape internal
// double quotes by doubling them. Prefix values starting with formula characters
// (=, +, -, @) with a tab to prevent spreadsheet formula injection when the CSV
// is opened in Excel or LibreOffice. This function never touches the DOM.
function csvCell(val: unknown): string {
  const s = String(val ?? "");
  const safe = /^[=+\-@]/.test(s) ? `\t${s}` : s;
  return `"${safe.replaceAll('"', '""')}"`;
}

function exportCsv(filename: string, rows: unknown[]) {
  if (!rows.length) return;
  const first = rows[0] as Record<string, unknown>;
  const headers = Object.keys(first);
  const csv = [
    headers.map(csvCell).join(","),
    ...rows.map((row) => {
      const r = row as Record<string, unknown>;
      return headers.map((h) => csvCell(r[h])).join(",");
    }),
  ].join("\n");
  const blob = new Blob([csv], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function OutcomeBadge({ outcome }: { outcome: string }) {
  return (
    <Badge
      variant="outline"
      className={
        outcome === "granted"
          ? "border-green-500 text-green-700 dark:text-green-400"
          : outcome === "denied"
            ? "border-red-500 text-red-700 dark:text-red-400"
            : "border-muted-foreground text-muted-foreground"
      }
    >
      {outcome}
    </Badge>
  );
}

// ─── Gate Activity Tab ────────────────────────────────────────────────────────

function GateActivityTab({
  dateFrom,
  dateTo,
  siteSlug,
}: {
  dateFrom: string;
  dateTo: string;
  siteSlug: string;
}) {
  const [granularity, setGranularity] = useQueryState("granularity", "day");
  const { data, isLoading } = useGetGateActivityReport({
    dateFrom,
    dateTo,
    siteSlug: siteSlug || undefined,
    granularity: granularity as "day" | "week" | "month",
  });

  const rows = data?.rows ?? [];

  const gates = [...new Set(rows.map((r) => r.doorName))];
  const pivoted = Object.entries(
    rows.reduce<Record<string, Record<string, number>>>((acc, r) => {
      if (!acc[r.date]) acc[r.date] = {};
      acc[r.date][r.doorName] = (acc[r.date][r.doorName] ?? 0) + r.entries;
      return acc;
    }, {}),
  ).map(([date, vals]) => ({ date, ...vals }));

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2 flex-wrap">
        <span className="text-sm text-muted-foreground">Granularity:</span>
        {(["day", "week", "month"] as const).map((g) => (
          <Button
            key={g}
            size="sm"
            variant={granularity === g ? "default" : "outline"}
            onClick={() => setGranularity(g)}
            className="capitalize"
          >
            {g}
          </Button>
        ))}
        <div className="ml-auto">
          <Button
            size="sm"
            variant="outline"
            disabled={!rows.length}
            onClick={() =>
              exportCsv(`gate-activity-${dateFrom}-${dateTo}.csv`, rows)
            }
          >
            <Download className="h-4 w-4 mr-1" /> Export CSV
          </Button>
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Entries &amp; Exits by Gate</CardTitle>
          <CardDescription>
            Entries = granted access events (credential accepted). Exits are tracked only when a
            dedicated exit reader is installed on the door — otherwise exits show as 0.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <Skeleton className="h-64 w-full" />
          ) : pivoted.length === 0 ? (
            <p className="text-center text-muted-foreground py-12">No access events in this range.</p>
          ) : (
            <ResponsiveContainer width="100%" height={300}>
              <BarChart data={pivoted} margin={{ top: 4, right: 8, bottom: 20, left: 0 }}>
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis
                  dataKey="date"
                  tick={{ fontSize: 11 }}
                  angle={-30}
                  textAnchor="end"
                  height={50}
                />
                <YAxis tick={{ fontSize: 11 }} allowDecimals={false} />
                <Tooltip />
                <Legend />
                {gates.slice(0, 8).map((gate, i) => (
                  <Bar
                    key={gate}
                    dataKey={gate}
                    fill={CREDENTIAL_COLORS[i % CREDENTIAL_COLORS.length]}
                    radius={[2, 2, 0, 0]}
                  />
                ))}
              </BarChart>
            </ResponsiveContainer>
          )}
        </CardContent>
      </Card>

      {rows.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Denied Attempts by Gate</CardTitle>
          </CardHeader>
          <CardContent>
            <ResponsiveContainer width="100%" height={200}>
              <BarChart
                data={Object.entries(
                  rows.reduce<Record<string, number>>((acc, r) => {
                    acc[r.doorName] = (acc[r.doorName] ?? 0) + r.denied;
                    return acc;
                  }, {}),
                ).map(([name, denied]) => ({ name, denied }))}
                margin={{ top: 4, right: 8, bottom: 20, left: 0 }}
              >
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis dataKey="name" tick={{ fontSize: 11 }} angle={-20} textAnchor="end" height={40} />
                <YAxis tick={{ fontSize: 11 }} allowDecimals={false} />
                <Tooltip />
                <Bar dataKey="denied" fill="#ef4444" radius={[2, 2, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

// ─── Peak Usage Tab ───────────────────────────────────────────────────────────

function PeakUsageTab({
  dateFrom,
  dateTo,
  siteSlug,
}: {
  dateFrom: string;
  dateTo: string;
  siteSlug: string;
}) {
  const { data, isLoading } = useGetPeakUsageReport({
    dateFrom,
    dateTo,
    siteSlug: siteSlug || undefined,
  });

  const allCells = data?.cells ?? [];
  const gates = data?.gates ?? [];
  const [selectedGate, setSelectedGate] = useState<string>("");

  useEffect(() => {
    if (gates.length && !selectedGate) setSelectedGate(gates[0]);
  }, [gates, selectedGate]);

  const filteredCells = selectedGate
    ? allCells.filter((c) => c.doorName === selectedGate)
    : allCells;

  const maxCount = Math.max(...filteredCells.map((c) => c.count), 1);

  const cellMap: Record<string, number> = {};
  for (const cell of filteredCells) {
    cellMap[`${cell.dayOfWeek}-${cell.hour}`] = cell.count;
  }

  const handleExport = () => {
    exportCsv(`peak-usage-${dateFrom}-${dateTo}.csv`, filteredCells);
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3 flex-wrap">
        <div className="flex items-center gap-2">
          <span className="text-sm text-muted-foreground">Gate:</span>
          <select
            className="border rounded px-2 py-1 text-sm bg-background"
            value={selectedGate}
            onChange={(e) => setSelectedGate(e.target.value)}
          >
            {gates.map((g) => (
              <option key={g} value={g}>{g}</option>
            ))}
          </select>
        </div>
        <div className="ml-auto">
          <Button size="sm" variant="outline" disabled={!filteredCells.length} onClick={handleExport}>
            <Download className="h-4 w-4 mr-1" /> Export CSV
          </Button>
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Activity Heatmap</CardTitle>
          <CardDescription>
            Peak access hours at {selectedGate || "all gates"} — by hour of day and day of week
          </CardDescription>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          {isLoading ? (
            <Skeleton className="h-48 w-full" />
          ) : filteredCells.length === 0 ? (
            <p className="text-center text-muted-foreground py-12">No access events in this range.</p>
          ) : (
            <div>
              <div className="flex items-center gap-1 mb-1 ml-10">
                {HOURS.map((h) => (
                  <div
                    key={h}
                    className="text-[9px] text-muted-foreground text-center"
                    style={{ width: 20, flexShrink: 0 }}
                  >
                    {h.endsWith("am") && (h === "12am" || h.startsWith("6") || h.startsWith("12")) ? h : ""}
                  </div>
                ))}
              </div>
              {DAYS.map((day, dow) => (
                <div key={day} className="flex items-center gap-1 mb-0.5">
                  <div className="text-[10px] text-muted-foreground w-10 text-right pr-1 shrink-0">
                    {day}
                  </div>
                  {Array.from({ length: 24 }, (_, hour) => {
                    const count = cellMap[`${dow}-${hour}`] ?? 0;
                    const intensity = count / maxCount;
                    const bg = `rgba(99, 102, 241, ${Math.max(intensity, count > 0 ? 0.08 : 0)})`;
                    return (
                      <div
                        key={hour}
                        title={`${day} ${HOURS[hour]}: ${count} events`}
                        style={{ width: 20, height: 20, background: bg, flexShrink: 0 }}
                        className="rounded-sm border border-border/30 cursor-default transition-colors"
                      />
                    );
                  })}
                </div>
              ))}
              <div className="flex items-center gap-2 mt-3">
                <span className="text-[10px] text-muted-foreground">Low</span>
                <div className="flex gap-0.5">
                  {[0.08, 0.25, 0.5, 0.75, 1].map((v) => (
                    <div
                      key={v}
                      style={{ width: 14, height: 14, background: `rgba(99, 102, 241, ${v})` }}
                      className="rounded-sm"
                    />
                  ))}
                </div>
                <span className="text-[10px] text-muted-foreground">High</span>
              </div>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

// ─── Credential Breakdown Tab ─────────────────────────────────────────────────

function CredentialBreakdownTab({
  dateFrom,
  dateTo,
  siteSlug,
}: {
  dateFrom: string;
  dateTo: string;
  siteSlug: string;
}) {
  const { data, isLoading } = useGetCredentialBreakdownReport({
    dateFrom,
    dateTo,
    siteSlug: siteSlug || undefined,
  });

  const items = data?.items ?? [];
  const totalGranted = items.reduce((s, i) => s + i.granted, 0);
  const totalDenied = items.reduce((s, i) => s + i.denied, 0);

  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        <Button
          size="sm"
          variant="outline"
          disabled={!items.length}
          onClick={() =>
            exportCsv(
              `credential-breakdown-${dateFrom}-${dateTo}.csv`,
              items,
            )
          }
        >
          <Download className="h-4 w-4 mr-1" /> Export CSV
        </Button>
      </div>

      <div className="grid md:grid-cols-2 gap-4">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Access Method Distribution</CardTitle>
          </CardHeader>
          <CardContent>
            {isLoading ? (
              <Skeleton className="h-64 w-full" />
            ) : items.length === 0 ? (
              <p className="text-center text-muted-foreground py-12">No data.</p>
            ) : (
              <ResponsiveContainer width="100%" height={250}>
                <PieChart>
                  <Pie
                    data={items}
                    dataKey="total"
                    nameKey="credentialType"
                    cx="50%"
                    cy="50%"
                    outerRadius={90}
                    label={({ credentialType, percent }) =>
                      `${credentialType} ${(percent * 100).toFixed(0)}%`
                    }
                    labelLine={false}
                  >
                    {items.map((_, i) => (
                      <Cell key={i} fill={CREDENTIAL_COLORS[i % CREDENTIAL_COLORS.length]} />
                    ))}
                  </Pie>
                  <Tooltip
                    formatter={(val, name) => [val, name]}
                  />
                </PieChart>
              </ResponsiveContainer>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Breakdown Details</CardTitle>
          </CardHeader>
          <CardContent>
            {isLoading ? (
              <Skeleton className="h-40 w-full" />
            ) : (
              <div className="space-y-3">
                <div className="flex justify-between text-sm font-medium border-b pb-2">
                  <span>Total Granted</span>
                  <span className="text-green-600">{totalGranted.toLocaleString()}</span>
                </div>
                <div className="flex justify-between text-sm font-medium border-b pb-2">
                  <span>Total Denied</span>
                  <span className="text-red-600">{totalDenied.toLocaleString()}</span>
                </div>
                <div className="space-y-2 pt-1">
                  {items.map((item, i) => (
                    <div key={item.credentialType} className="flex items-center gap-2 text-sm">
                      <div
                        className="h-3 w-3 rounded-full shrink-0"
                        style={{ background: CREDENTIAL_COLORS[i % CREDENTIAL_COLORS.length] }}
                      />
                      <span className="capitalize flex-1">{item.credentialType}</span>
                      <span className="text-muted-foreground text-xs">
                        {item.granted} granted / {item.denied} denied
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

// ─── Resident History Tab ─────────────────────────────────────────────────────

function ResidentHistoryTab({
  dateFrom,
  dateTo,
  siteSlug,
  isBoard = false,
}: {
  dateFrom: string;
  dateTo: string;
  siteSlug: string;
  isBoard?: boolean;
}) {
  const [search, setSearch] = useState("");
  const [offset, setOffset] = useState(0);
  const limit = 25;

  const { data, isLoading } = useGetResidentHistoryReport({
    dateFrom,
    dateTo,
    siteSlug: siteSlug || undefined,
    // Board users cannot search by name — backend ignores it anyway, but also hide the UI
    search: isBoard ? undefined : (search || undefined),
    limit,
    offset,
  });

  const events = data?.events ?? [];
  const total = data?.total ?? 0;
  const totalPages = Math.ceil(total / limit);
  const currentPage = Math.floor(offset / limit) + 1;

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2 flex-wrap">
        {!isBoard && (
          <Input
            placeholder="Search by resident name…"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setOffset(0);
            }}
            className="max-w-xs"
          />
        )}
        <div className={isBoard ? "" : "ml-auto"}>
          <Button
            size="sm"
            variant="outline"
            disabled={!events.length}
            onClick={() =>
              exportCsv(
                `resident-history-${dateFrom}-${dateTo}.csv`,
                events,
              )
            }
          >
            <Download className="h-4 w-4 mr-1" /> Export CSV
          </Button>
        </div>
      </div>

      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Resident</TableHead>
                <TableHead>Gate / Door</TableHead>
                <TableHead>Site</TableHead>
                <TableHead>Time</TableHead>
                <TableHead>Credential</TableHead>
                <TableHead>Outcome</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? (
                Array.from({ length: 5 }).map((_, i) => (
                  <TableRow key={i}>
                    {Array.from({ length: 6 }).map((_, j) => (
                      <TableCell key={j}>
                        <Skeleton className="h-4 w-full" />
                      </TableCell>
                    ))}
                  </TableRow>
                ))
              ) : events.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={6} className="text-center text-muted-foreground py-10">
                    No events found.
                  </TableCell>
                </TableRow>
              ) : (
                events.map((event) => (
                  <TableRow key={event.id}>
                    <TableCell>
                      {event.residentId && event.residentName ? (
                        isBoard ? (
                          <span className="font-medium text-sm">{event.residentName}</span>
                        ) : (
                          <Link
                            href={`/residents/${event.residentId}`}
                            className="font-medium text-primary hover:underline"
                          >
                            {event.residentName}
                          </Link>
                        )
                      ) : (
                        <span className="text-muted-foreground text-sm">Unknown</span>
                      )}
                    </TableCell>
                    <TableCell className="max-w-[160px] truncate">
                      {event.doorName ?? "—"}
                    </TableCell>
                    <TableCell className="text-sm">{event.siteName}</TableCell>
                    <TableCell className="text-sm text-muted-foreground whitespace-nowrap">
                      {format(new Date(event.eventTimestamp), "MMM d, h:mm a")}
                    </TableCell>
                    <TableCell>
                      <span className="capitalize text-sm">
                        {event.credentialType ?? "—"}
                      </span>
                    </TableCell>
                    <TableCell>
                      <OutcomeBadge outcome={event.outcome} />
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {totalPages > 1 && (
        <div className="flex items-center justify-between text-sm text-muted-foreground">
          <span>
            {total.toLocaleString()} events — page {currentPage} of {totalPages}
          </span>
          <div className="flex gap-1">
            <Button
              size="sm"
              variant="outline"
              disabled={offset === 0}
              onClick={() => setOffset(Math.max(0, offset - limit))}
            >
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={offset + limit >= total}
              onClick={() => setOffset(offset + limit)}
            >
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Anomalies Tab ────────────────────────────────────────────────────────────

function AnomaliesTab({
  dateFrom,
  dateTo,
  siteSlug,
}: {
  dateFrom: string;
  dateTo: string;
  siteSlug: string;
}) {
  const [quietHourStart, setQuietHourStart] = useState(0);
  const [quietHourEnd, setQuietHourEnd] = useState(5);

  const { data, isLoading } = useGetAnomalyReport({
    dateFrom,
    dateTo,
    siteSlug: siteSlug || undefined,
    quietHourStart,
    quietHourEnd,
  });

  const items = data?.items ?? [];
  const deniedCount = data?.deniedCount ?? 0;
  const afterHoursCount = data?.afterHoursCount ?? 0;

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-4 flex-wrap">
        <div className="flex items-center gap-2 text-sm">
          <Clock className="h-4 w-4 text-muted-foreground" />
          <span className="text-muted-foreground">Quiet hours:</span>
          <select
            className="border rounded px-2 py-1 text-sm bg-background"
            value={quietHourStart}
            onChange={(e) => setQuietHourStart(Number(e.target.value))}
          >
            {Array.from({ length: 24 }, (_, i) => (
              <option key={i} value={i}>
                {HOURS[i]}
              </option>
            ))}
          </select>
          <span className="text-muted-foreground">to</span>
          <select
            className="border rounded px-2 py-1 text-sm bg-background"
            value={quietHourEnd}
            onChange={(e) => setQuietHourEnd(Number(e.target.value))}
          >
            {Array.from({ length: 24 }, (_, i) => (
              <option key={i} value={i}>
                {HOURS[i]}
              </option>
            ))}
          </select>
        </div>
        <div className="ml-auto">
          <Button
            size="sm"
            variant="outline"
            disabled={!items.length}
            onClick={() =>
              exportCsv(
                `anomalies-${dateFrom}-${dateTo}.csv`,
                items,
              )
            }
          >
            <Download className="h-4 w-4 mr-1" /> Export CSV
          </Button>
        </div>
      </div>

      <div className="grid sm:grid-cols-2 gap-4">
        <Card className="border-red-200 dark:border-red-900">
          <CardHeader className="pb-2">
            <CardTitle className="text-base flex items-center gap-2">
              <Ban className="h-4 w-4 text-red-500" /> Denied Attempts
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-3xl font-bold text-red-600">{deniedCount}</div>
            <p className="text-xs text-muted-foreground mt-1">in the selected period</p>
          </CardContent>
        </Card>
        <Card className="border-amber-200 dark:border-amber-900">
          <CardHeader className="pb-2">
            <CardTitle className="text-base flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-amber-500" /> After-Hours Access
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-3xl font-bold text-amber-600">{afterHoursCount}</div>
            <p className="text-xs text-muted-foreground mt-1">
              granted between {HOURS[quietHourStart]}–{HOURS[quietHourEnd]}
            </p>
          </CardContent>
        </Card>
      </div>

      {isLoading ? (
        <div className="space-y-2">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-16 w-full" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <Card>
          <CardContent className="text-center text-muted-foreground py-10">
            No anomalies found in this range.
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-2">
          {items.slice(0, 100).map((item) => (
            <Card key={`${item.type}-${item.id}`} className="py-0">
              <CardContent className="p-4">
                <div className="flex items-start gap-3">
                  {item.type === "denied" ? (
                    <Ban className="h-4 w-4 text-red-500 mt-0.5 shrink-0" />
                  ) : (
                    <AlertTriangle className="h-4 w-4 text-amber-500 mt-0.5 shrink-0" />
                  )}
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-medium text-sm">
                        {item.residentName ?? "Unknown resident"}
                      </span>
                      <Badge
                        variant="outline"
                        className={
                          item.type === "denied"
                            ? "border-red-400 text-red-600 text-xs"
                            : "border-amber-400 text-amber-600 text-xs"
                        }
                      >
                        {item.type === "denied" ? "Access Denied" : "After Hours"}
                      </Badge>
                      <OutcomeBadge outcome={item.outcome} />
                    </div>
                    <div className="text-xs text-muted-foreground mt-0.5 flex gap-3 flex-wrap">
                      <span>{item.doorName ?? "Unknown gate"}</span>
                      <span>{item.siteName}</span>
                      {item.credentialType && (
                        <span className="capitalize">{item.credentialType}</span>
                      )}
                    </div>
                  </div>
                  <div className="text-xs text-muted-foreground whitespace-nowrap shrink-0">
                    {format(new Date(item.eventTimestamp), "MMM d, h:mm a")}
                  </div>
                </div>
              </CardContent>
            </Card>
          ))}
          {items.length >= 100 && (
            <p className="text-xs text-center text-muted-foreground">
              Showing first 100 of {items.length} anomalies. Export CSV for the full list.
            </p>
          )}
        </div>
      )}
    </div>
  );
}

// ─── Shared Reports Content ───────────────────────────────────────────────────

export function ReportsContent({ isBoard = false }: { isBoard?: boolean }) {
  const today = format(new Date(), "yyyy-MM-dd");
  const thirtyDaysAgo = format(subDays(new Date(), 30), "yyyy-MM-dd");

  const [dateFrom, setDateFrom] = useQueryState("from", thirtyDaysAgo);
  const [dateTo, setDateTo] = useQueryState("to", today);
  const [siteSlug, setSiteSlug] = useQueryState("site", "");
  const [tab, setTab] = useQueryState("tab", "gate-activity");

  const { data: sites } = useListSites();

  const quickRange = (days: number) => {
    setDateFrom(format(subDays(new Date(), days), "yyyy-MM-dd"));
    setDateTo(today);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold tracking-tight flex items-center gap-2">
            <BarChart3 className="h-7 w-7" />
            {isBoard ? "Community Reports" : "HOA Reports"}
          </h1>
          <p className="text-muted-foreground text-sm mt-1">
            Harpers Preserve — access event analytics for board reporting
          </p>
        </div>
        {!isBoard && (
          <Link
            href={`/reports/board?from=${dateFrom}&to=${dateTo}&site=${siteSlug}`}
            target="_blank"
          >
            <Button variant="outline" className="gap-2">
              <Printer className="h-4 w-4" />
              Board Report
            </Button>
          </Link>
        )}
      </div>

      <Card>
        <CardContent className="pt-4 pb-3">
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-2">
              <label className="text-sm text-muted-foreground">From</label>
              <input
                type="date"
                value={dateFrom}
                max={dateTo}
                onChange={(e) => setDateFrom(e.target.value)}
                className="border rounded px-2 py-1 text-sm bg-background"
              />
            </div>
            <div className="flex items-center gap-2">
              <label className="text-sm text-muted-foreground">To</label>
              <input
                type="date"
                value={dateTo}
                min={dateFrom}
                max={today}
                onChange={(e) => setDateTo(e.target.value)}
                className="border rounded px-2 py-1 text-sm bg-background"
              />
            </div>
            <div className="flex gap-1">
              {[7, 30, 90].map((d) => (
                <Button
                  key={d}
                  size="sm"
                  variant="outline"
                  onClick={() => quickRange(d)}
                  className="text-xs h-8"
                >
                  {d}d
                </Button>
              ))}
            </div>
            <Select value={siteSlug || "all"} onValueChange={(v) => setSiteSlug(v === "all" ? "" : v)}>
              <SelectTrigger className="w-48 h-8 text-sm">
                <SelectValue placeholder="All sites" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All sites</SelectItem>
                {(sites ?? []).map((site) => (
                  <SelectItem key={site.slug} value={site.slug}>
                    {site.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </CardContent>
      </Card>

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="flex-wrap h-auto">
          <TabsTrigger value="gate-activity">Gate Activity</TabsTrigger>
          <TabsTrigger value="peak-usage">Peak Usage</TabsTrigger>
          <TabsTrigger value="credentials">Credentials</TabsTrigger>
          <TabsTrigger value="history">Resident History</TabsTrigger>
          <TabsTrigger value="anomalies">Anomalies</TabsTrigger>
        </TabsList>

        <TabsContent value="gate-activity" className="mt-4">
          <GateActivityTab dateFrom={dateFrom} dateTo={dateTo} siteSlug={siteSlug} />
        </TabsContent>
        <TabsContent value="peak-usage" className="mt-4">
          <PeakUsageTab dateFrom={dateFrom} dateTo={dateTo} siteSlug={siteSlug} />
        </TabsContent>
        <TabsContent value="credentials" className="mt-4">
          <CredentialBreakdownTab dateFrom={dateFrom} dateTo={dateTo} siteSlug={siteSlug} />
        </TabsContent>
        <TabsContent value="history" className="mt-4">
          <ResidentHistoryTab dateFrom={dateFrom} dateTo={dateTo} siteSlug={siteSlug} isBoard={isBoard} />
        </TabsContent>
        <TabsContent value="anomalies" className="mt-4">
          <AnomaliesTab dateFrom={dateFrom} dateTo={dateTo} siteSlug={siteSlug} />
        </TabsContent>
      </Tabs>
    </div>
  );
}

// ─── Main Reports Page ────────────────────────────────────────────────────────

export default function Reports() {
  return (
    <Layout>
      <ReportsContent />
    </Layout>
  );
}
