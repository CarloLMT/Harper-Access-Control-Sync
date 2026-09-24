export interface ImportIdentity {
  firstName: string;
  lastName: string;
  email?: string | null;
  unitNumber?: string | null;
  address?: string | null;
}

export interface ImportResidentRecord extends ImportIdentity {
  id: number;
  role?: string;
  archivedAt?: Date | string | null;
}

export interface ImportAccountRecord {
  residentId: number;
  siteId: number;
  unifiUserId?: string | null;
}

export interface ImportNfcRecord {
  residentId: number;
  type: string;
  nfcToken: string | null;
}

export const importNfcToken = (value: string | null | undefined) => {
  const token = value?.trim() ?? "";
  // PIN hashes, mobile identifiers and missing/obviously invalid tokens are not NFC evidence.
  return token && /^[a-f0-9]{6,}$/i.test(token) ? token.toUpperCase() : "";
};

export interface ImportResolution {
  status: "linked" | "match" | "new" | "review";
  reason: string;
  residentId: number | null;
  candidates: ImportResidentRecord[];
}

const normalized = (value: string | null | undefined) =>
  (value ?? "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

export const normalizedImportEmail = (value: string | null | undefined) =>
  (value ?? "").trim().toLocaleLowerCase();
export const normalizedImportName = (value: ImportIdentity) =>
  normalized(`${value.firstName ?? ""}${value.lastName ?? ""}`);
export const normalizedImportAddress = (value: ImportIdentity) =>
  normalized(value.unitNumber || value.address);

export function fillMissingResidentFields(
  resident: ImportResidentRecord,
  incoming: ImportIdentity,
): { patch: Partial<ImportIdentity>; conflicts: string[] } {
  const patch: Partial<ImportIdentity> = {};
  const conflicts: string[] = [];
  for (const field of ["firstName", "lastName", "email", "unitNumber", "address"] as const) {
    const current = resident[field]?.trim() ?? "";
    const supplied = incoming[field]?.trim() ?? "";
    if (!current && supplied) patch[field] = supplied;
    else if (current && supplied && (
      field === "email"
        ? normalizedImportEmail(current) !== normalizedImportEmail(supplied)
        : normalized(current) !== normalized(supplied)
    )) conflicts.push(field);
  }
  return { patch, conflicts };
}

export function resolveUnifiImport(
  incoming: ImportIdentity & { siteId: number; unifiUserId: string; existingResidentId?: number; nfcTokens?: string[] },
  residents: ImportResidentRecord[],
  accounts: ImportAccountRecord[],
  credentials: ImportNfcRecord[] = [],
): ImportResolution {
  const byId = new Map(residents.map((resident) => [resident.id, resident]));
  const sourceOwners = [...new Set(accounts
    .filter((account) => account.siteId === incoming.siteId && account.unifiUserId === incoming.unifiUserId)
    .map((account) => account.residentId))];
  const sourceCandidates = sourceOwners.map((id) => byId.get(id)).filter(Boolean) as ImportResidentRecord[];
  const tokens = new Set((incoming.nfcTokens ?? []).map(importNfcToken).filter(Boolean));
  const credentialOwners = new Set(credentials
    .filter((credential) => credential.type === "nfc" && tokens.has(importNfcToken(credential.nfcToken)))
    .map((credential) => credential.residentId));
  const email = normalizedImportEmail(incoming.email);
  const name = normalizedImportName(incoming);
  const matchableResidents = residents.filter((resident) => (resident.role ?? "resident") === "resident");
  const sameName = name ? matchableResidents.filter((resident) => normalizedImportName(resident) === name) : [];
  const sameEmail = email ? matchableResidents.filter((resident) => normalizedImportEmail(resident.email) === email) : [];
  const evidenceOwners = new Set([...sourceOwners, ...credentialOwners, ...sameEmail.map((resident) => resident.id)]);
  const evidenceCandidates = [...evidenceOwners].map((id) => byId.get(id)).filter(Boolean) as ImportResidentRecord[];
  const plausible = [...new Map([...evidenceCandidates, ...sameName].map((resident) => [resident.id, resident])).values()];
  if (evidenceOwners.size > 1) {
    return { status: "review", reason: "Strong identifiers point to different resident profiles.", residentId: null, candidates: plausible };
  }
  if (sourceOwners.length !== 0) {
    if (sourceOwners.length !== 1 || sourceCandidates.length !== 1 || sourceCandidates[0].archivedAt) {
      return { status: "review", reason: "Controller account has multiple or archived owners.", residentId: null, candidates: sourceCandidates };
    }
    if (incoming.existingResidentId !== undefined && incoming.existingResidentId !== sourceOwners[0]) {
      return { status: "review", reason: "Controller account is already linked to another resident.", residentId: null, candidates: sourceCandidates };
    }
    return { status: "linked", reason: "Exact site and controller account link.", residentId: sourceOwners[0], candidates: sourceCandidates };
  }


  if (incoming.existingResidentId !== undefined) {
    const selected = byId.get(incoming.existingResidentId);
    if (evidenceOwners.size && !evidenceOwners.has(incoming.existingResidentId)) {
      return { status: "review", reason: "Selected resident conflicts with an existing strong identifier owner.", residentId: null, candidates: plausible };
    }
    if (!selected || selected.archivedAt || !plausible.some((resident) => resident.id === selected.id)) {
      return { status: "review", reason: "Selected resident is not an active plausible identity candidate.", residentId: null, candidates: plausible };
    }
    const siteAccount = accounts.find((account) => account.residentId === selected.id && account.siteId === incoming.siteId);
    if (siteAccount?.unifiUserId && siteAccount.unifiUserId !== incoming.unifiUserId) {
      return { status: "review", reason: "Selected resident already owns a different account at this site.", residentId: null, candidates: plausible };
    }
    return { status: "match", reason: "Staff-confirmed active identity candidate.", residentId: selected.id, candidates: plausible };
  }

  if (!name) {
    return { status: "review", reason: "Controller account has no usable name identity.", residentId: null, candidates: plausible };
  }
  if (sameEmail.length > 1 || credentialOwners.size > 1) {
    return { status: "review", reason: "Email belongs to multiple resident profiles.", residentId: null, candidates: plausible };
  }
  if (credentialOwners.size === 1) {
    const selected = byId.get([...credentialOwners][0]);
    if (!selected || selected.archivedAt || !name || normalizedImportName(selected) !== name ||
        (email && normalizedImportEmail(selected.email) && normalizedImportEmail(selected.email) !== email)) {
      return { status: "review", reason: "NFC card ownership conflicts with profile identity or is archived.", residentId: null, candidates: plausible };
    }
    const siteAccounts = accounts.filter((account) => account.residentId === selected.id && account.siteId === incoming.siteId);
    if (siteAccounts.some((account) => account.unifiUserId && account.unifiUserId !== incoming.unifiUserId)) {
      return { status: "review", reason: "NFC owner already owns a different account at this site.", residentId: null, candidates: plausible };
    }
    return { status: "match", reason: "Unique NFC card token and compatible full name.", residentId: selected.id, candidates: plausible };
  }
  if (sameEmail.length === 1) {
    const selected = sameEmail[0];
    if (selected.archivedAt || normalizedImportName(selected) !== name) {
      return { status: "review", reason: "Email and resident name evidence conflict.", residentId: null, candidates: plausible };
    }
    const siteAccount = accounts.find((account) => account.residentId === selected.id && account.siteId === incoming.siteId);
    if (siteAccount?.unifiUserId && siteAccount.unifiUserId !== incoming.unifiUserId) {
      return { status: "review", reason: "Matching resident already owns a different account at this site.", residentId: null, candidates: plausible };
    }
    return { status: "match", reason: "Unique email and compatible full name.", residentId: selected.id, candidates: plausible };
  }
  if (sameName.length > 1) {
    return { status: "review", reason: "Full name matches multiple resident profiles.", residentId: null, candidates: plausible };
  }
  if (sameName.length === 1) {
    const selected = sameName[0];
    const selectedEmail = normalizedImportEmail(selected.email);
    const emailConflict = Boolean(email && selectedEmail && email !== selectedEmail);
    return { status: "review", reason: emailConflict ? "Full name matches but email evidence conflicts." : "Name-only or archived identity requires review.", residentId: null, candidates: plausible };
  }
  return { status: "new", reason: "No local email or full-name identity evidence.", residentId: null, candidates: [] };
}

/** In-memory identity indexes keep a 15k-row batch from becoming an O(n²) scan. */
export class UnifiImportResolutionIndex {
  private readonly residents: ImportResidentRecord[] = [];
  private readonly accounts: ImportAccountRecord[] = [];
  private readonly byId = new Map<number, ImportResidentRecord>();
  private readonly byEmail = new Map<string, ImportResidentRecord[]>();
  private readonly byName = new Map<string, ImportResidentRecord[]>();
  private readonly bySource = new Map<string, ImportAccountRecord[]>();
  private readonly byOwnerSite = new Map<string, ImportAccountRecord[]>();
  private readonly byNfc = new Map<string, ImportNfcRecord[]>();
  private readonly indexedKeys = new Map<number, { email: string; name: string }>();

  constructor(residents: ImportResidentRecord[], accounts: ImportAccountRecord[], credentials: ImportNfcRecord[] = []) {
    residents.forEach((resident) => this.addResident(resident));
    accounts.forEach((account) => this.addAccount(account));
    credentials.forEach((credential) => {
      if (credential.type !== "nfc") return;
      const token = importNfcToken(credential.nfcToken);
      if (token) this.byNfc.set(token, [...(this.byNfc.get(token) ?? []), credential]);
    });
  }

  addResident(resident: ImportResidentRecord): void {
    const old = this.indexedKeys.get(resident.id);
    if (old?.email) this.byEmail.set(old.email, (this.byEmail.get(old.email) ?? []).filter((item) => item.id !== resident.id));
    if (old?.name) this.byName.set(old.name, (this.byName.get(old.name) ?? []).filter((item) => item.id !== resident.id));
    if (!old) this.residents.push(resident);
    this.byId.set(resident.id, resident);
    const email = normalizedImportEmail(resident.email);
    const name = normalizedImportName(resident);
    this.indexedKeys.set(resident.id, { email, name });
    if (email) this.byEmail.set(email, [...(this.byEmail.get(email) ?? []), resident]);
    if (name) this.byName.set(name, [...(this.byName.get(name) ?? []), resident]);
  }

  addAccount(account: ImportAccountRecord): void {
    this.accounts.push(account);
    const source = `${account.siteId}\0${account.unifiUserId ?? ""}`;
    this.bySource.set(source, [...(this.bySource.get(source) ?? []), account]);
    const owner = `${account.residentId}\0${account.siteId}`;
    this.byOwnerSite.set(owner, [...(this.byOwnerSite.get(owner) ?? []), account]);
  }

  resolve(incoming: ImportIdentity & { siteId: number; unifiUserId: string; existingResidentId?: number; nfcTokens?: string[] }): ImportResolution {
    const sourceAccounts = this.bySource.get(`${incoming.siteId}\0${incoming.unifiUserId}`) ?? [];
    const selected = incoming.existingResidentId === undefined ? [] : [this.byId.get(incoming.existingResidentId)].filter(Boolean) as ImportResidentRecord[];
    const candidates = [...new Map([
      ...(this.byEmail.get(normalizedImportEmail(incoming.email)) ?? []),
      ...(this.byName.get(normalizedImportName(incoming)) ?? []),
      ...sourceAccounts.map((account) => this.byId.get(account.residentId)).filter(Boolean) as ImportResidentRecord[],
      ...selected,
      ...(incoming.nfcTokens ?? []).flatMap((token) => (this.byNfc.get(importNfcToken(token)) ?? [])
        .map((credential) => this.byId.get(credential.residentId)).filter(Boolean) as ImportResidentRecord[]),
    ].map((resident) => [resident.id, resident])).values()];
    const relevantAccounts = [...new Map([
      ...sourceAccounts,
      ...candidates.flatMap((resident) => this.byOwnerSite.get(`${resident.id}\0${incoming.siteId}`) ?? []),
    ].map((account) => [`${account.residentId}\0${account.siteId}\0${account.unifiUserId}`, account])).values()];
    const relevantCredentials = (incoming.nfcTokens ?? []).flatMap((token) => this.byNfc.get(importNfcToken(token)) ?? []);
    return resolveUnifiImport(incoming, candidates, relevantAccounts, relevantCredentials);
  }
}