import type { EastGateCatchUpResident } from "@workspace/api-client-react";

function csvCell(value: string | number) {
  let text = String(value);
  // Prevent spreadsheet formulas in resident-supplied fields.
  if (/^\s*[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

export function createCatchUpCsv(rows: EastGateCatchUpResident[]): string {
  const header = [
    "Resident ID", "Resident name", "Address", "Category",
    "Batch ID", "East Gate status", "Review reason", "East Gate error",
  ];
  return "\uFEFF" + [header, ...rows.map(row => [
    row.id,
    `${row.firstName} ${row.lastName}`.trim(),
    row.address ?? "",
    row.eligible ? "Ready to Sync" : "Review Required",
    row.batchId ?? "",
    row.eastStatus,
    row.blockedReason ?? "",
    row.eastError ?? "",
  ])].map(row => row.map(csvCell).join(",")).join("\r\n");
}

export function downloadCatchUpCsv(rows: EastGateCatchUpResident[], category: "ready" | "review") {
  const blob = new Blob([createCatchUpCsv(rows)], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `east-gate-${category}-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Give the browser time to start reading the download before releasing it.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}