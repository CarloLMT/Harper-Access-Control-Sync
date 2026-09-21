import type { EastGateCatchUpResident } from "@workspace/api-client-react";

export async function downloadCatchUpCsv(rows: EastGateCatchUpResident[], category: "ready" | "review") {
  if (!rows.length) throw new Error("There are no residents to export.");
  // One bulk request for the whole list, never one request per resident.
  const base = import.meta.env.BASE_URL.replace(/\/$/, "");
  const response = await fetch(`${base}/api/residents/export`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ residentIds: rows.map(row => row.id) }),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(body?.error ?? `Resident export failed (${response.status}).`);
  }
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `east-gate-${category}-resident-data-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}