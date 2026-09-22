import type { UnifiImportSitePreview } from "@workspace/api-client-react";

function csvCell(value: string | number): string {
  const text = String(value);
  // Quoting alone does not stop spreadsheet formulas from executing.
  const safe = /^[\s]*[=+@\-\t\r\n]/.test(text) ? `'${text}` : text;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function buildUnifiScanCsv(sites: UnifiImportSitePreview[]): { csv: string; count: number } {
  const rows: (string | number)[][] = [[
    "Site / NVR", "Site ID", "UniFi User ID", "First Name", "Last Name", "Email",
    "Groups", "Credential Count", "License Plate Count", "Import Status", "Resident ID",
  ]];
  for (const site of sites) {
    if (site.loading || site.queued || site.error) continue;
    for (const user of site.users) {
      rows.push([
        site.siteName, site.siteId, user.unifiUserId, user.firstName, user.lastName,
        user.email ?? "", user.groups.join("; "), user.credentialCount, user.licensePlateCount,
        user.alreadyImported ? "Already imported" : "Ready to import", user.existingResidentId ?? "",
      ]);
    }
  }
  return { csv: "\uFEFF" + rows.map(row => row.map(csvCell).join(",")).join("\r\n") + "\r\n", count: rows.length - 1 };
}

export function downloadUnifiScanCsv(sites: UnifiImportSitePreview[], label: string): number {
  const { csv, count } = buildUnifiScanCsv(sites);
  if (!count) throw new Error("No completed scan results are available to export.");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8;" }));
  const link = document.createElement("a");
  link.href = url;
  const safeLabel = label.replace(/[^a-z0-9_-]+/gi, "-").replace(/^-|-$/g, "") || "site";
  link.download = `unifi-users-${safeLabel}-${new Date().toISOString().replace(/[:.]/g, "-")}.csv`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return count;
}