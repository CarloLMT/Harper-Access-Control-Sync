export type LinkedAccount = {
  siteId: number;
  siteSlug: string;
  siteName: string;
  residentId: number;
  firstName: string;
  lastName: string;
  address: string | null;
  archivedAt: Date | null;
  mergedInto: number | null;
  unifiUserId: string | null;
};

export type IntercomReportRow = {
  residentId: number;
  residentName: string;
  address: string;
  intendedLabel: string;
  unifiUserId: string;
  linkStatus: string;
  flags: string[];
  directoryStatus: "Unavailable";
  invitationStatus: "Unavailable";
};

export type IntercomReportSite = {
  siteId: number;
  siteSlug: string;
  siteName: string;
  rows: IntercomReportRow[];
};

export const reportColumns = [
  "Resident ID", "UniFi User ID", "Resident Name", "Address", "Intended Directory Label",
  "Local Link Status", "Local Integrity Flags", "Directory Membership (not readable)",
  "Invitation Status (not readable)",
] as const;

export function buildIntercomReport(
  sites: Array<{ id: number; slug: string; name: string }>,
  accounts: LinkedAccount[],
): IntercomReportSite[] {
  return sites.map(site => {
    const linked = accounts.filter(account => account.siteId === site.id);
    const owners = new Map<string, Set<number>>();
    for (const account of linked) {
      const userId = account.unifiUserId?.trim();
      if (!userId) continue;
      if (!owners.has(userId)) owners.set(userId, new Set());
      owners.get(userId)!.add(account.residentId);
    }
    return {
      siteId: site.id, siteSlug: site.slug, siteName: site.name,
      rows: linked.map(account => {
        const userId = account.unifiUserId?.trim() ?? "";
        const address = account.address?.trim() ?? "";
        const lastName = account.lastName.trim();
        const flags: string[] = [];
        if (!userId) flags.push("Missing UniFi user ID in local link");
        if (userId && (owners.get(userId)?.size ?? 0) > 1) flags.push("UniFi user ID linked to multiple Resident IDs on this site");
        if (account.archivedAt) flags.push("Archived local resident");
        if (account.mergedInto !== null) flags.push(`Merged into Resident ID ${account.mergedInto}`);
        if (!address) flags.push("Missing street address");
        if (!lastName) flags.push("Missing surname");
        return {
          residentId: account.residentId,
          residentName: `${account.firstName.trim()} ${lastName}`.trim(),
          address,
          intendedLabel: lastName && address ? `${lastName} – ${address}` : "",
          unifiUserId: userId,
          linkStatus: flags.some(flag => flag !== "Missing street address" && flag !== "Missing surname") ? "Review local link" : "Linked locally; not verified on controller",
          flags,
          directoryStatus: "Unavailable" as const,
          invitationStatus: "Unavailable" as const,
        };
      }).sort((a, b) => a.residentId - b.residentId),
    };
  });
}

export function reportCells(row: IntercomReportRow): string[] {
  return [
    String(row.residentId), row.unifiUserId, row.residentName, row.address, row.intendedLabel,
    row.linkStatus, row.flags.join("; "), row.directoryStatus, row.invitationStatus,
  ];
}

function safeCell(value: string): string {
  // Excel also interprets tab/newline-prefixed formulae. Neutralize at export.
  return /^[\s\u0000-\u001f]*[=+\-@]/u.test(value) ? `'${value}` : value;
}

export function reportCsv(site: IntercomReportSite): string {
  const quote = (value: string) => `"${safeCell(value).replace(/"/g, '""')}"`;
  return "\uFEFF" + [reportColumns, ...site.rows.map(reportCells)]
    .map(row => row.map(quote).join(",")).join("\r\n") + "\r\n";
}

function xmlEscape(value: string): string {
  return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;")
    .replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

export function reportWorksheet(site: IntercomReportSite): string {
  const rows = [reportColumns, ...site.rows.map(reportCells)];
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>` +
    rows.map((cells, index) => `<row r="${index + 1}">` + cells.map(value =>
      `<c t="inlineStr"><is><t xml:space="preserve">${xmlEscape(value)}</t></is></c>`).join("") + `</row>`).join("") +
    `</sheetData></worksheet>`;
}