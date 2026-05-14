import { useEffect } from "react";
import { useLocation } from "wouter";
import { format } from "date-fns";
import {
  useGetGateActivityReport,
  useGetPeakUsageReport,
  useGetCredentialBreakdownReport,
  useGetResidentHistoryReport,
  useGetAnomalyReport,
} from "@workspace/api-client-react";
import { Printer } from "lucide-react";
import { Button } from "@/components/ui/button";

function useQueryParam(name: string, fallback: string) {
  const search = typeof window !== "undefined" ? window.location.search : "";
  const params = new URLSearchParams(search);
  return params.get(name) ?? fallback;
}

export default function BoardReport() {
  const today = format(new Date(), "yyyy-MM-dd");
  const thirtyDaysAgo = format(new Date(Date.now() - 30 * 24 * 60 * 60 * 1000), "yyyy-MM-dd");

  const dateFrom = useQueryParam("from", thirtyDaysAgo);
  const dateTo = useQueryParam("to", today);
  const siteSlug = useQueryParam("site", "");

  const queryParams = { dateFrom, dateTo, siteSlug: siteSlug || undefined };

  const { data: gateData } = useGetGateActivityReport({ ...queryParams, granularity: "day" });
  const { data: peakData } = useGetPeakUsageReport(queryParams);
  const { data: credData } = useGetCredentialBreakdownReport(queryParams);
  const { data: historyData } = useGetResidentHistoryReport({ ...queryParams, limit: 20 });
  const { data: anomalyData } = useGetAnomalyReport(queryParams);

  useEffect(() => {
    document.title = `Harpers Preserve HOA — Board Report ${dateFrom} to ${dateTo}`;
  }, [dateFrom, dateTo]);

  const rows = gateData?.rows ?? [];
  const credItems = credData?.items ?? [];
  const historyEvents = historyData?.events ?? [];
  const anomalyItems = anomalyData?.items ?? [];
  const gates = peakData?.gates ?? [];

  const gateTotals = rows.reduce<Record<string, { entries: number; exits: number; denied: number }>>((acc, r) => {
    if (!acc[r.doorName]) acc[r.doorName] = { entries: 0, exits: 0, denied: 0 };
    acc[r.doorName].entries += r.entries;
    acc[r.doorName].exits += r.exits;
    acc[r.doorName].denied += r.denied;
    return acc;
  }, {});
  const sortedGates = Object.entries(gateTotals).sort((a, b) => b[1].entries - a[1].entries);

  const totalEntries = sortedGates.reduce((s, [, v]) => s + v.entries, 0);
  const totalDenied = anomalyData?.deniedCount ?? 0;
  const totalAfterHours = anomalyData?.afterHoursCount ?? 0;
  const credTotal = credItems.reduce((s, i) => s + i.total, 0);

  const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

  const peakCells = peakData?.cells ?? [];
  const peakByGate: Record<string, { count: number; hour: number; dayOfWeek: number }[]> = {};
  for (const cell of peakCells) {
    if (!peakByGate[cell.doorName]) peakByGate[cell.doorName] = [];
    peakByGate[cell.doorName].push(cell);
  }
  const peakGateSummary = gates.map((gate) => {
    const cells = peakByGate[gate] ?? [];
    if (!cells.length) return { gate, peakHour: "N/A", peakDay: "N/A" };
    const top = cells.reduce((best, c) => (c.count > best.count ? c : best), cells[0]);
    const hour = top.hour;
    const ampm = hour >= 12 ? "pm" : "am";
    const h12 = hour % 12 === 0 ? 12 : hour % 12;
    return { gate, peakHour: `${h12}${ampm}`, peakDay: DAYS[top.dayOfWeek] };
  });

  return (
    <>
      <style>{`
        @media print {
          .no-print { display: none !important; }
          body { font-size: 11pt; }
          .page-break { page-break-before: always; }
        }
        body { font-family: system-ui, -apple-system, sans-serif; color: #111; }
      `}</style>

      <div className="max-w-4xl mx-auto px-8 py-8">
        <div className="flex items-start justify-between mb-8 no-print">
          <div />
          <Button variant="outline" className="gap-2" onClick={() => window.print()}>
            <Printer className="h-4 w-4" />
            Print / Save as PDF
          </Button>
        </div>

        <header className="mb-8 border-b pb-6">
          <div className="text-xs uppercase tracking-widest text-gray-500 mb-1">
            Harpers Preserve HOA — Confidential
          </div>
          <h1 className="text-3xl font-bold mb-1">Access Activity Report</h1>
          <p className="text-gray-600 text-sm">
            Period: {dateFrom} to {dateTo}
            {siteSlug ? ` · Site: ${siteSlug}` : " · All Sites"}
            {" · "}Generated {format(new Date(), "MMM d, yyyy")}
          </p>
        </header>

        <section className="mb-8">
          <h2 className="text-lg font-semibold mb-3 border-b pb-1">Executive Summary</h2>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-center">
            <div className="border rounded p-4">
              <div className="text-3xl font-bold text-indigo-700">{totalEntries.toLocaleString()}</div>
              <div className="text-xs text-gray-500 mt-1">Total Entries</div>
            </div>
            <div className="border rounded p-4">
              <div className="text-3xl font-bold text-gray-800">{credTotal.toLocaleString()}</div>
              <div className="text-xs text-gray-500 mt-1">Access Events</div>
            </div>
            <div className="border rounded p-4">
              <div className="text-3xl font-bold text-amber-600">{totalDenied.toLocaleString()}</div>
              <div className="text-xs text-gray-500 mt-1">Denied Attempts</div>
            </div>
            <div className="border rounded p-4">
              <div className="text-3xl font-bold text-red-600">{totalAfterHours.toLocaleString()}</div>
              <div className="text-xs text-gray-500 mt-1">After-Hours Events</div>
            </div>
          </div>
        </section>

        <section className="mb-8">
          <h2 className="text-lg font-semibold mb-3 border-b pb-1">Gate Activity</h2>
          {sortedGates.length === 0 ? (
            <p className="text-gray-400 text-sm italic">No access events recorded in this period.</p>
          ) : (
            <>
              <table className="w-full text-sm border-collapse">
                <thead>
                  <tr className="bg-gray-50 text-left">
                    <th className="border px-3 py-2">Gate / Door</th>
                    <th className="border px-3 py-2 text-right">Entries</th>
                    <th className="border px-3 py-2 text-right">Exits¹</th>
                    <th className="border px-3 py-2 text-right">Denied</th>
                    <th className="border px-3 py-2 text-right">Entry Rate</th>
                  </tr>
                </thead>
                <tbody>
                  {sortedGates.map(([gate, v]) => (
                    <tr key={gate} className="border-b">
                      <td className="border px-3 py-2">{gate}</td>
                      <td className="border px-3 py-2 text-right">{v.entries.toLocaleString()}</td>
                      <td className="border px-3 py-2 text-right text-gray-400">
                        {v.exits > 0 ? v.exits.toLocaleString() : "—"}
                      </td>
                      <td className="border px-3 py-2 text-right">{v.denied.toLocaleString()}</td>
                      <td className="border px-3 py-2 text-right">
                        {v.entries + v.denied > 0
                          ? `${Math.round((v.entries / (v.entries + v.denied)) * 100)}%`
                          : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="text-xs text-gray-400 mt-2">
                ¹ Exit counts require a dedicated exit reader on the door. Doors without exit
                readers show "—". Entries = granted credential events (gate opened).
              </p>
            </>
          )}
        </section>

        <section className="mb-8">
          <h2 className="text-lg font-semibold mb-3 border-b pb-1">Peak Usage by Gate</h2>
          {peakGateSummary.length === 0 ? (
            <p className="text-gray-400 text-sm italic">No usage data available.</p>
          ) : (
            <table className="w-full text-sm border-collapse">
              <thead>
                <tr className="bg-gray-50 text-left">
                  <th className="border px-3 py-2">Gate / Door</th>
                  <th className="border px-3 py-2">Busiest Hour</th>
                  <th className="border px-3 py-2">Busiest Day</th>
                </tr>
              </thead>
              <tbody>
                {peakGateSummary.map((row) => (
                  <tr key={row.gate} className="border-b">
                    <td className="border px-3 py-2">{row.gate}</td>
                    <td className="border px-3 py-2">{row.peakHour}</td>
                    <td className="border px-3 py-2">{row.peakDay}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>

        <section className="mb-8">
          <h2 className="text-lg font-semibold mb-3 border-b pb-1">Credential Breakdown</h2>
          {credItems.length === 0 ? (
            <p className="text-gray-400 text-sm italic">No credential data available.</p>
          ) : (
            <table className="w-full text-sm border-collapse">
              <thead>
                <tr className="bg-gray-50 text-left">
                  <th className="border px-3 py-2">Credential Type</th>
                  <th className="border px-3 py-2 text-right">Granted</th>
                  <th className="border px-3 py-2 text-right">Denied</th>
                  <th className="border px-3 py-2 text-right">Total</th>
                  <th className="border px-3 py-2 text-right">Share</th>
                </tr>
              </thead>
              <tbody>
                {credItems.map((item) => (
                  <tr key={item.credentialType} className="border-b">
                    <td className="border px-3 py-2 capitalize">{item.credentialType}</td>
                    <td className="border px-3 py-2 text-right">{item.granted.toLocaleString()}</td>
                    <td className="border px-3 py-2 text-right">{item.denied.toLocaleString()}</td>
                    <td className="border px-3 py-2 text-right">{item.total.toLocaleString()}</td>
                    <td className="border px-3 py-2 text-right">
                      {credTotal > 0 ? `${Math.round((item.total / credTotal) * 100)}%` : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>

        <section className="mb-8">
          <h2 className="text-lg font-semibold mb-3 border-b pb-1">
            Anomalies & Flags
            {anomalyItems.length > 0 && (
              <span className="ml-2 text-sm font-normal text-red-600">
                ({anomalyItems.length} event{anomalyItems.length !== 1 ? "s" : ""})
              </span>
            )}
          </h2>
          {anomalyItems.length === 0 ? (
            <p className="text-gray-400 text-sm italic">No anomalies detected in this period.</p>
          ) : (
            <table className="w-full text-sm border-collapse">
              <thead>
                <tr className="bg-gray-50 text-left">
                  <th className="border px-3 py-2">Type</th>
                  <th className="border px-3 py-2">Gate</th>
                  <th className="border px-3 py-2">Resident</th>
                  <th className="border px-3 py-2">Time</th>
                </tr>
              </thead>
              <tbody>
                {anomalyItems.slice(0, 30).map((item, i) => (
                  <tr key={i} className="border-b">
                    <td className="border px-3 py-2">
                      {item.type === "denied" ? "Denied Attempt" : "After-Hours"}
                    </td>
                    <td className="border px-3 py-2">{item.doorName ?? "—"}</td>
                    <td className="border px-3 py-2">{item.residentName ?? "Unknown"}</td>
                    <td className="border px-3 py-2 text-xs">
                      {new Date(item.eventTimestamp).toLocaleString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {anomalyItems.length > 30 && (
            <p className="text-xs text-gray-500 mt-1">Showing first 30 of {anomalyItems.length} events.</p>
          )}
        </section>

        <section className="mb-8">
          <h2 className="text-lg font-semibold mb-3 border-b pb-1">Recent Resident Activity</h2>
          {historyEvents.length === 0 ? (
            <p className="text-gray-400 text-sm italic">No access events in this period.</p>
          ) : (
            <table className="w-full text-sm border-collapse">
              <thead>
                <tr className="bg-gray-50 text-left">
                  <th className="border px-3 py-2">Resident</th>
                  <th className="border px-3 py-2">Gate</th>
                  <th className="border px-3 py-2">Outcome</th>
                  <th className="border px-3 py-2">Credential</th>
                  <th className="border px-3 py-2">Time</th>
                </tr>
              </thead>
              <tbody>
                {historyEvents.map((evt, i) => (
                  <tr key={i} className="border-b">
                    <td className="border px-3 py-2">{evt.residentName ?? "—"}</td>
                    <td className="border px-3 py-2">{evt.doorName ?? "—"}</td>
                    <td className="border px-3 py-2 capitalize">
                      <span
                        style={{
                          color: evt.outcome === "granted" ? "#16a34a" : "#dc2626",
                          fontWeight: 500,
                        }}
                      >
                        {evt.outcome}
                      </span>
                    </td>
                    <td className="border px-3 py-2 capitalize">{evt.credentialType ?? "—"}</td>
                    <td className="border px-3 py-2 text-xs">
                      {new Date(evt.eventTimestamp).toLocaleString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>

        <footer className="border-t pt-4 text-xs text-gray-400 text-center">
          Harpers Preserve HOA · ResiSync Ops · Report generated {format(new Date(), "PPP")} ·
          Data source: UniFi Access
        </footer>
      </div>
    </>
  );
}
