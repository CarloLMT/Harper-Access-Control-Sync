import { createHash, timingSafeEqual } from "node:crypto";

export type Row = Record<string, any>;
export type CandidateRow = { id: number; confidence: string; source: Record<string, string> };
export type CandidateGroup = { group: string; rows: CandidateRow[]; disposition: string };
export type Resolution = { identityConfirmed?: boolean; retainPrimaryFields?: string[]; reason: string };
export const normalizeDuplicateName = (v: unknown) => String(v ?? "").trim().toLowerCase().replace(/\s+/g, " ");
export function fingerprint(value: unknown): string {
  const stable = (v: any): any => v instanceof Date ? v.toISOString() : Array.isArray(v) ? v.map(stable) : v && typeof v === "object"
    ? Object.fromEntries(Object.keys(v).sort().map(k => [k, stable(v[k])])) : v;
  return createHash("sha256").update(JSON.stringify(stable(value))).digest("hex");
}
export function executionBlocker(report: Row, actor: number, reviewToken: unknown, nowMs = Date.now()): string | null {
  if (report.status !== "ready") return "A complete successful dry-run is required.";
  if (!Number.isFinite(new Date(report.expiresAt).getTime()) || new Date(report.expiresAt).getTime() <= nowMs)
    return "Dry-run expired. Generate and review a new report.";
  const expected = typeof report.reviewHash === "string" ? Buffer.from(report.reviewHash) : Buffer.alloc(0);
  const actual = Buffer.from(fingerprint(reviewToken));
  if (typeof reviewToken !== "string" || report.reviewActor !== actor || expected.length !== actual.length || !timingSafeEqual(expected, actual))
    return "Explicit review of this immutable report by this staff member is required.";
  if (report.backup?.status !== "verified" || typeof report.backup?.reference !== "string" || !report.backup.reference)
    return "Successful private backup and isolated restore verification are required.";
  return null;
}

/** RFC4180 parser: preserves every input row, including missing live IDs. */
export function parseCandidateCsv(csv: string): CandidateGroup[] {
  if (csv.length > 2_000_000) throw new Error("CSV exceeds 2 MB.");
  const records: string[][] = []; let row: string[] = []; let cell = ""; let quoted = false;
  for (let i = 0; i < csv.length; i++) {
    const c = csv[i]!;
    if (c === '"') {
      if (quoted && csv[i + 1] === '"') { cell += '"'; i++; }
      else if (!quoted && cell.length || quoted && csv[i + 1] && ![",", "\r", "\n"].includes(csv[i + 1]!)) throw new Error("Malformed quoted CSV.");
      else quoted = !quoted;
    } else if (c === "," && !quoted) { row.push(cell); cell = ""; }
    else if ((c === "\n" || c === "\r") && !quoted) {
      if (c === "\r" && csv[i + 1] === "\n") i++;
      row.push(cell); if (row.some(Boolean)) records.push(row); row = []; cell = "";
    } else cell += c;
  }
  if (quoted) throw new Error("Unterminated CSV quote.");
  row.push(cell); if (row.some(Boolean)) records.push(row);
  const headers = records.shift()?.map(h => h.replace(/^\uFEFF/, "").trim()) ?? [];
  if (!["group", "match_confidence", "id"].every(h => headers.includes(h))) throw new Error("CSV requires group, match_confidence and id columns.");
  if (new Set(headers).size !== headers.length) throw new Error("Duplicate CSV headers.");
  const groups = new Map<string, CandidateGroup>(); const seen = new Set<number>();
  for (const record of records) {
    if (record.length !== headers.length) throw new Error("CSV column count mismatch.");
    const source = Object.fromEntries(headers.map((h, i) => [h, record[i]!]));
    const id = Number(source.id); const group = source.group?.trim();
    if (!Number.isSafeInteger(id) || id <= 0 || !group) throw new Error("Each CSV row needs a positive resident ID and group.");
    if (seen.has(id)) throw new Error(`Resident ${id} occurs more than once; overlapping imported groups require correction.`);
    seen.add(id);
    if (!groups.has(group)) groups.set(group, { group, rows: [], disposition: "review" });
    groups.get(group)!.rows.push({ id, confidence: source.match_confidence!, source });
  }
  if (!groups.size) throw new Error("CSV has no candidate rows.");
  return [...groups.values()];
}

export function recommendPrimary(residents: Row[], counts: Map<number, { gates: number; credentials: number; complete: boolean }>): number | null {
  if (!residents.length || residents.some(r => !counts.get(r.id)?.complete)) return null;
  return [...residents].sort((a, b) => {
    const ac = counts.get(a.id)!; const bc = counts.get(b.id)!;
    return bc.gates - ac.gates || bc.credentials - ac.credentials ||
      new Date(a.created_at).getTime() - new Date(b.created_at).getTime() || a.id - b.id;
  })[0]!.id;
}

export function sameIdentity(a: Row, b: Row): boolean {
  const name = (r: Row) => normalizeDuplicateName(`${r.first_name ?? ""} ${r.last_name ?? ""}`);
  if (![a, b].every(r => normalizeDuplicateName(r.first_name) && normalizeDuplicateName(r.last_name))) return false;
  if (name(a) !== name(b)) return false;
  return ["email", "phone", "address"].some(field => {
    if (field === "address" && normalizeDuplicateName(a.unit_number) !== normalizeDuplicateName(b.unit_number)) return false;
    const norm = (value: unknown) => {
      if (field !== "phone") return normalizeDuplicateName(value);
      const digits = String(value ?? "").replace(/\D/g, "");
      return digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits.length >= 7 ? digits : "";
    };
    return !!norm(a[field]) && norm(a[field]) === norm(b[field]);
  });
}

export function distinctCredentialCount(residentId: number, tables: Record<string, Row[]>, remoteUsers: Row[] = []): number {
  const set = new Set<string>();
  for (const c of tables.credentials?.filter(c => c.resident_id === residentId) ?? [])
    set.add(`${c.type}:${c.type === "nfc" ? String(c.nfc_token ?? c.id).toLowerCase() : c.pin_value ?? c.unifi_credential_id ?? c.id}`);
  for (const v of tables.vehicles?.filter(v => v.resident_id === residentId) ?? []) {
    set.add(`vehicle:${String(v.license_plate).trim().toUpperCase()}:${v.state ?? ""}`);
    for (const k of ["license_plate", "rfid_tag", "toll_tag_number", "nfc_card"]) if (v[k])
      set.add(`${k === "nfc_card" ? "nfc" : k}:${k === "license_plate" ? String(v[k]).trim().toUpperCase() : k === "nfc_card" ? String(v[k]).toLowerCase() : v[k]}`);
  }
  for (const user of remoteUsers) {
    if (user.pin_code?.token) set.add(`pin:${user.pin_code.token}`);
    for (const n of user.nfc_cards ?? []) if (n.token) set.add(`nfc:${String(n.token).toLowerCase()}`);
    for (const p of user.license_plates ?? []) if (p.credential) set.add(`license_plate:${String(p.credential).trim().toUpperCase()}`);
  }
  return set.size;
}

export const CONTACT_FIELDS = ["email", "phone", "address", "unit_number", "sec_first_name", "sec_last_name", "sec_address", "sec_email", "sec_phone", "notes"];
export function planLocal(group: CandidateGroup, tables: Record<string, Row[]>, sites: Row[], primaryId: number | null, resolution?: Resolution) {
  const residents = tables.residents ?? [];
  const conflicts: string[] = []; const blockers: string[] = [];
  if (residents.length !== group.rows.length) blockers.push("MISSING_RESIDENT: one or more uploaded IDs are missing.");
  for (const row of group.rows) {
    const current = residents.find(r => r.id === row.id);
    if (!current) continue;
    const changed = ["first_name", "last_name", "email", "phone", "address", "unit_number"]
      .filter(field => Object.hasOwn(row.source, field) && normalizeDuplicateName(row.source[field]) !== normalizeDuplicateName(current[field]));
    if (row.source.created_at && new Date(row.source.created_at).getTime() !== new Date(current.created_at).getTime())
      changed.push("created_at");
    if (changed.length) blockers.push(`SOURCE_CHANGED:${row.id}: uploaded ${changed.join(", ")} no longer matches the live profile. Re-import current candidate data for review.`);
  }
  if (group.rows.length < 2) blockers.push("Group needs at least two residents.");
  const primary = residents.find(r => r.id === primaryId);
  const automaticIdentity = residents.length > 1 && residents.every((a, i) => residents.slice(i + 1).every(b => sameIdentity(a, b)));
  const identityConfirmed = automaticIdentity ||
    !!resolution?.identityConfirmed && !!resolution.reason.trim();
  if (!identityConfirmed) blockers.push("IDENTITY_REVIEW: matching name plus email, phone or address is not confirmed.");
  if (!primary) blockers.push("INCOMPLETE_INVENTORY: primary selection requires complete remote inventories or explicit manual selection.");
  if (residents.some(r => r.archived_at || r.merged_into || r.lease_expires_at && new Date(r.lease_expires_at).getTime() <= Date.now()))
    blockers.push("INELIGIBLE_RESIDENT: archived, merged or expired profiles cannot gain access.");
  if (residents.some(r => r.resident_type === "tenant" && !r.lease_expires_at))
    blockers.push("UNAPPROVED_TENANT: lease approval is required; merge cannot grant approval.");
  if (residents.some(r => r.unifi_user_id && !(tables.resident_unifi_accounts ?? []).some(a => a.resident_id === r.id && a.unifi_user_id === r.unifi_user_id)))
    blockers.push("LEGACY_LINK_UNRESOLVED: a legacy remote user reference has no exact per-site account mapping.");
  if (new Set(residents.map(r => r.role)).size > 1 || new Set(residents.map(r => r.resident_type)).size > 1)
    blockers.push("INCOMPATIBLE_ACCESS_CLASS: roles or resident types differ.");
  if (new Set(residents.map(r => r.lease_expires_at ?? null)).size > 1)
    blockers.push("INCOMPATIBLE_LEASE_EXPIRY: merging cannot extend any source entitlement.");
  if ((tables.credentials ?? []).some(c => c.type === "pin" && !c.pin_value || c.type === "nfc" && !c.nfc_token))
    blockers.push("INCOMPLETE_CREDENTIAL: credential value unavailable; preservation cannot be verified.");
  const fieldFills: Row = {};
  for (const field of CONTACT_FIELDS) {
    const values = [...new Set(residents.map(r => r[field]).filter(v => v != null && String(v).trim()))];
    if (values.length > 1 && !(resolution?.reason?.trim() && resolution.retainPrimaryFields?.includes(field)))
      conflicts.push(`FIELD:${field}: incompatible nonblank values; retain primary explicitly and preserve alternatives in provenance.`);
    if (primary && !primary[field] && values.length === 1) fieldFills[field] = values[0];
  }
  const pins = new Set((tables.credentials ?? []).filter(c => c.type === "pin").map(c => c.pin_value).filter(Boolean));
  if (pins.size > 1) blockers.push("MULTIPLE_PINS_UNSUPPORTED: controller exposes one PIN per account. Every unique PIN must be retained; choosing one would discard access.");
  if ((tables.credentials ?? []).some(c => c.type === "mobile_app"))
    blockers.push("MOBILE_TRANSFER_UNSUPPORTED: device ownership/transfer contract is not verified.");
  if ((tables.vehicles ?? []).some(v => v.rfid_tag || v.toll_tag_number))
    blockers.push("EZ_TOLL_TAG_UNSUPPORTED: provisioning/readback contract is not verified.");
  const moves = Object.entries(tables).filter(([t]) => t !== "residents").flatMap(([category, rows]) =>
    rows.filter(r => r.resident_id !== primaryId).map(r => ({ category, sourceId: r.resident_id ?? r.entity_id ?? null, recordId: r.id ?? r.group_id,
      description: ["access_events", "activity_logs", "console_verification_results", "sync_batch_members"].includes(category)
        ? "Retain original history reference; linked by protected merge provenance."
        : category === "credentials" ? `Preserve ${r.type} credential #${r.id}; relink to primary without disclosing the token in reports.`
        : category === "vehicles" ? `Preserve vehicle #${r.id}, plate ${r.license_plate}, and every stored EZ/toll/NFC attribute.`
        : `Preserve ${category} record and relink to primary.` })));
  for (const source of residents.filter(r => r.id !== primaryId)) for (const field of CONTACT_FIELDS) {
    if (source[field] && source[field] !== primary?.[field]) moves.push({ category: "protected_contact_provenance", sourceId: source.id,
      recordId: field, description: `Retain source ${field} in protected before/after provenance; never overwrite a populated primary value.` } as any);
  }
  for (const field of Object.keys(fieldFills)) moves.push({ category: "field", sourceId: primaryId, recordId: field, description: `Fill blank ${field}; do not overwrite populated values.` } as any);
  for (const site of sites) if (new Set(site.accounts.map((a: Row) => a.remoteUserId).filter(Boolean)).size > 1)
    blockers.push(`MULTIPLE_REMOTE_USERS:${site.siteId}: cannot collapse separate accounts on one site.`);
  for (const site of sites) if (site.status !== "confirmed") blockers.push(`SITE:${site.siteId}: ${site.detail}`);
  if (group.disposition !== "review") blockers.push(`DISPOSITION:${group.disposition}`);
  return { group: group.group, confidence: [...new Set(group.rows.map(r => r.confidence))].join(" / "),
    rows: group.rows.map(r => ({ id: r.id, confidence: r.confidence, source: { first_name: r.source.first_name, last_name: r.source.last_name } })),
    primaryId, secondaryIds: group.rows.map(r => r.id).filter(id => id !== primaryId),
    rationale: "Most confirmed linked gates, then most distinct credentials/vehicles, then oldest creation time, then lowest ID. Incomplete evidence never counts as zero.",
    identityConfirmed, eligibleHigh: group.rows.every(r => r.confidence === "HIGH") && automaticIdentity && !resolution && !conflicts.length && !blockers.length,
    conflicts, blockers, moves, sites, residents: residents.map(({ unifi_user_id, ...r }) => r),
    disposition: group.disposition, fieldFills };
}

export function reportCsv(groups: Row[]): string {
  const quote = (value: unknown) => {
    let s = typeof value === "string" ? value : JSON.stringify(value ?? "");
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return `"${s.replace(/"/g, '""')}"`;
  };
  const columns = ["group", "primaryId", "secondaryIds", "rationale", "moves", "sites", "conflicts", "blockers"];
  return [columns, ...groups.map(g => columns.map(c => g[c]))].map(row => row.map(quote).join(",")).join("\r\n");
}