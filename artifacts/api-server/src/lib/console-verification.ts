import { and, desc, eq, gt, inArray, isNull, lt, or, sql } from "drizzle-orm";
import {
  accessPoliciesTable,
  consoleVerificationResultsTable,
  consoleVerificationRunsTable,
  credentialsTable,
  db,
  residentAccessPoliciesTable,
  residentUnifiAccountsTable,
  residentsTable,
  unifiSitesTable,
} from "@workspace/db";
import { randomUUID } from "node:crypto";
import { createSiteClient, type UnifiPolicy, type UnifiUser } from "./unifi";
import { logger } from "./logger";
import { runBackgroundOperation } from "./dev-maintenance";
import { confirmsExpectedPinToken, confirmsExpectedNfcToken } from "./unifi-credential-guards";
import { assertResidentNotMergeLocked } from "./duplicate-guards";

export type VerificationStatus =
  | "verified" | "missing" | "policy_mismatch" | "identity_unmatched" | "pending_changes" | "unknown";
export type VerificationCounts = {
  verified: number; missing: number; policyMismatch: number; identityUnmatched: number;
  pendingChanges: number; unknown: number;
};
const zeroCounts = (): VerificationCounts => ({
  verified: 0, missing: 0, policyMismatch: 0, identityUnmatched: 0, pendingChanges: 0, unknown: 0,
});

type Candidate = {
  id: number; firstName: string; lastName: string; email: string | null; hasPendingChanges: boolean; updatedAt: Date;
};
type Assessment = { status: VerificationStatus; detail: string; userId?: string };
const residentName = (resident: Pick<Candidate, "firstName" | "lastName">) =>
  `${resident.firstName} ${resident.lastName}`.trim();

export function normalizeVerificationEmail(value: string | null | undefined): string {
  return (value ?? "").trim().toLocaleLowerCase();
}

function remoteEmails(user: UnifiUser): string[] {
  return [...new Set([user.user_email, user.email].map(normalizeVerificationEmail).filter(Boolean))];
}

/**
 * Resolve only when the evidence has exactly one meaning. It deliberately never
 * writes a discovered ID back to resident_unifi_accounts.
 */
export function resolveVerificationIdentity(
  resident: Pick<Candidate, "id" | "email">,
  storedUserId: string | null,
  users: UnifiUser[],
  localOwnersByUserId: Map<string, number[]>,
  localEmailOwnerCounts: Map<string, number>,
): Assessment {
  const email = normalizeVerificationEmail(resident.email);
  const byId = new Map(users.map((user) => [user.id, user]));
  if (storedUserId) {
    const owners = localOwnersByUserId.get(storedUserId) ?? [];
    if (owners.length !== 1 || owners[0] !== resident.id) {
      return { status: "identity_unmatched", detail: "Stored UniFi user ID is assigned to more than one local resident." };
    }
    const user = byId.get(storedUserId);
    if (user) {
      const emails = remoteEmails(user);
      if (email && emails.length > 0 && !emails.includes(email)) {
        return { status: "identity_unmatched", detail: "Stored UniFi user ID has a contradictory console email." };
      }
      return { status: "verified", detail: "Stored site user ID found in complete console inventory.", userId: user.id };
    }
    // A known local identifier was absent from a complete inventory. We can
    // report missing only after checking whether an unambiguous email points
    // elsewhere; that would make this a mapping conflict, not absence.
  }
  if (!email) {
    if (storedUserId) return { status: "missing", detail: "Exact stored user ID is absent from the complete console inventory." };
    return { status: "identity_unmatched", detail: "No stored site user ID or normalized email is available for safe matching." };
  }
  if ((localEmailOwnerCounts.get(email) ?? 0) !== 1) {
    return { status: "identity_unmatched", detail: "Normalized portal email is shared by multiple eligible residents." };
  }
  const matches = users.filter((user) => remoteEmails(user).includes(email));
  if (matches.length > 1) {
    return { status: "identity_unmatched", detail: "Normalized email matches multiple console users." };
  }
  if (matches.length === 1) {
    const user = matches[0]!;
    if (storedUserId && user.id !== storedUserId) {
      return {
        status: "identity_unmatched",
        detail: "The stored site user ID is absent, but the email matches a different console user. Review the identity mapping before treating this resident as verified.",
      };
    }
    const owners = localOwnersByUserId.get(user.id) ?? [];
    if (owners.length > 0 && (owners.length !== 1 || owners[0] !== resident.id)) {
      return { status: "identity_unmatched", detail: "Email-matched console user belongs to a different local identity mapping." };
    }
    return { status: "verified", detail: "Unique normalized email matched a console user; mapping was not changed.", userId: user.id };
  }
  return { status: "missing", detail: "No stored user ID or unique normalized email was found in the complete console inventory." };
}

/** Pure policy decision used after a complete inventory and explicit user-policy GET. */
export function assessVerificationPolicy(
  mappedPolicies: UnifiPolicy[],
  confirmedPolicies: UnifiPolicy[],
): Pick<Assessment, "status" | "detail"> {
  if (mappedPolicies.length === 0) {
    return { status: "policy_mismatch", detail: "No locally assigned policy maps to a policy on this site's console." };
  }
  const confirmedIds = new Set(confirmedPolicies.map((policy) => policy.id));
  if (!mappedPolicies.every((policy) => confirmedIds.has(policy.id))) {
    return { status: "policy_mismatch", detail: "One or more required site-mapped local policies are not assigned to the console user." };
  }
  return {
    status: "verified",
    detail: "Console user and every target-site mapped access policy were confirmed. Vehicle plates remain outside this verification scope.",
  };
}

/** Persisted not_synced is the existing normal sync queue, not a live push. */
export function shouldQueueReconciliation(input: {
  complete: boolean; status: VerificationStatus; storedUserId: string | null;
  eligible: boolean; unchanged: boolean;
}): boolean {
  return input.complete && input.eligible && input.unchanged && !!input.storedUserId &&
    (input.status === "missing" || input.status === "policy_mismatch");
}

function count(status: VerificationStatus, counts: VerificationCounts): void {
  if (status === "verified") counts.verified++;
  else if (status === "missing") counts.missing++;
  else if (status === "policy_mismatch") counts.policyMismatch++;
  else if (status === "identity_unmatched") counts.identityUnmatched++;
  else if (status === "pending_changes") counts.pendingChanges++;
  else counts.unknown++;
}

function publicRun(run: typeof consoleVerificationRunsTable.$inferSelect) {
  const { heartbeatAt: _heartbeatAt, ...publicFields } = run;
  return { ...publicFields, counts: run.counts as VerificationCounts };
}

async function loadPopulation(): Promise<{ eligible: Candidate[]; excludedTotal: number }> {
  const now = new Date();
  const residents = await db.select({
    id: residentsTable.id, firstName: residentsTable.firstName, lastName: residentsTable.lastName,
    email: residentsTable.email, residentType: residentsTable.residentType,
    selfRegistered: residentsTable.selfRegistered, leaseExpiresAt: residentsTable.leaseExpiresAt,
    hasPendingChanges: residentsTable.hasPendingChanges, updatedAt: residentsTable.updatedAt,
  }).from(residentsTable).where(isNull(residentsTable.archivedAt));
  const eligible = residents.filter((resident) =>
    !resident.selfRegistered &&
    (resident.residentType !== "tenant" ||
      // leaseExpiresAt is stamped by the established tenant approval path, so it
      // is the existing source of truth and also excludes expired leases.
      (resident.leaseExpiresAt !== null && resident.leaseExpiresAt > now)),
  ).map(({ residentType: _residentType, selfRegistered: _selfRegistered, leaseExpiresAt: _lease, ...resident }) => resident);
  return { eligible, excludedTotal: residents.length - eligible.length };
}

async function saveUnknownResults(runId: string, residents: Candidate[], detail: string): Promise<void> {
  const checkedAt = new Date();
  // Bound inserts keep a 3,700-resident snapshot to a handful of database calls.
  for (let index = 0; index < residents.length; index += 300) {
    await db.insert(consoleVerificationResultsTable).values(residents.slice(index, index + 300).map((resident) => ({
      runId, residentId: resident.id, residentName: residentName(resident), status: "unknown" as const, detail, checkedAt,
    }))).onConflictDoUpdate({
      target: [consoleVerificationResultsTable.runId, consoleVerificationResultsTable.residentId],
      set: { status: "unknown", detail, checkedAt },
    });
  }
}

async function finishIncomplete(
  runId: string, residents: Candidate[], status: "incomplete" | "failed" | "interrupted", error: string,
): Promise<void> {
  await saveUnknownResults(runId, residents, "Unknown: this scan did not complete, so it is not evidence of console absence or policy state.");
  const counts = zeroCounts();
  counts.unknown = residents.length;
  await db.update(consoleVerificationRunsTable).set({
    status, phase: status, finishedAt: new Date(), heartbeatAt: new Date(), counts, error,
  }).where(eq(consoleVerificationRunsTable.id, runId));
}

/** True only while the database-backed global verification lock is held. */
export async function hasActiveConsoleVerification(): Promise<boolean> {
  return (await db.select({ id: consoleVerificationRunsTable.id }).from(consoleVerificationRunsTable)
    .where(eq(consoleVerificationRunsTable.status, "running")).limit(1)).length > 0;
}

export async function recoverInterruptedConsoleVerifications(): Promise<void> {
  const runs = await db.select({ id: consoleVerificationRunsTable.id }).from(consoleVerificationRunsTable)
    .where(and(
      eq(consoleVerificationRunsTable.status, "running"),
      or(
        isNull(consoleVerificationRunsTable.heartbeatAt),
        lt(consoleVerificationRunsTable.heartbeatAt, new Date(Date.now() - 2 * 60 * 1000)),
      ),
    ));
  for (const run of runs) {
    const results = await db.select({ residentId: consoleVerificationResultsTable.residentId })
      .from(consoleVerificationResultsTable).where(eq(consoleVerificationResultsTable.runId, run.id));
    const counts = zeroCounts();
    counts.unknown = results.length;
    if (results.length === 0) {
      const population = await loadPopulation();
      await saveUnknownResults(run.id, population.eligible, "Unknown: the server restarted before this scan completed.");
      counts.unknown = population.eligible.length;
    }
    await db.update(consoleVerificationResultsTable).set({
      status: "unknown",
      detail: "Unknown: the server restarted before this scan completed.",
      checkedAt: new Date(),
    }).where(eq(consoleVerificationResultsTable.runId, run.id));
    await db.update(consoleVerificationRunsTable).set({
      status: "interrupted", phase: "interrupted", finishedAt: new Date(), counts,
      error: "Server restarted before the read-only verification scan completed.",
    }).where(eq(consoleVerificationRunsTable.id, run.id));
  }
  if (runs.length) logger.warn({ count: runs.length }, "Interrupted console verification scans recovered");
}

/** Starts safe stale-heartbeat recovery without any schema work at startup. */
export function startConsoleVerificationRecovery(): void {
  void runBackgroundOperation("console verification recovery", recoverInterruptedConsoleVerifications).catch((error) =>
    logger.error({ err: error }, "Console verification recovery failed"),
  );
  const timer = setInterval(() => {
    void runBackgroundOperation("console verification recovery", async () => {
      await recoverInterruptedConsoleVerifications();
      // Explicit production opt-in only. No startup/build/dev controller calls,
      // and this schedules existing read-only scans, never the push engine.
      if (process.env.NODE_ENV !== "production" || process.env.CONSOLE_RECONCILIATION_ENABLED !== "true") return;
      const sites = await db.select().from(unifiSitesTable).where(eq(unifiSitesTable.isActive, true));
      for (const site of sites) {
        const latest = await latestRunForSite(site.id);
        if (latest && (latest.status === "running" || latest.startedAt.getTime() > Date.now() - 24 * 60 * 60 * 1000)) continue;
        await startConsoleVerificationRun(site.id);
      }
    }).catch((error) =>
      logger.error({ err: error }, "Console verification recovery failed"),
    );
  }, 60_000);
  timer.unref();
}

async function scan(
  runId: string,
  site: typeof unifiSitesTable.$inferSelect,
  population: { eligible: Candidate[]; excludedTotal: number },
): Promise<void> {
  const { eligible, excludedTotal } = population;
  const startedAt = new Date();
  await saveUnknownResults(runId, eligible, "Unknown: read-only console inventory is in progress.");
  const token = process.env[site.tokenEnvKey];
  if (!token) return finishIncomplete(runId, eligible, "failed", `API token is not configured for ${site.name}.`);
  await db.update(consoleVerificationRunsTable).set({
    phase: "inventory", eligibleTotal: eligible.length, excludedTotal,
  }).where(eq(consoleVerificationRunsTable.id, runId));
  try {
    const client = createSiteClient(site.slug, token, site.bridgeHost ?? undefined);
    // Both reads are GETs. listUsersStrict fails closed on timeout, malformed,
    // repeated, or unbounded pagination and never returns a partial list.
    const users = await client.listUsersStrict(async (inventoryCount) => {
      await db.update(consoleVerificationRunsTable).set({
        inventoryCount, phase: "inventory", heartbeatAt: new Date(),
      }).where(eq(consoleVerificationRunsTable.id, runId));
    });
    const policies = await client.fetchPoliciesStrict();
    await db.update(consoleVerificationRunsTable).set({
      phase: "verifying", inventoryCount: users.length, inventoryComplete: true, heartbeatAt: new Date(),
    }).where(eq(consoleVerificationRunsTable.id, runId));

    const eligibleIds = eligible.map((resident) => resident.id);
    const [accounts, assignments, credentials] = await Promise.all([
      eligibleIds.length ? db.select({ residentId: residentUnifiAccountsTable.residentId, unifiUserId: residentUnifiAccountsTable.unifiUserId })
        .from(residentUnifiAccountsTable).where(eq(residentUnifiAccountsTable.siteId, site.id)) : [],
      eligibleIds.length ? db.select({ residentId: residentAccessPoliciesTable.residentId, name: accessPoliciesTable.name, unifiPolicyId: accessPoliciesTable.unifiPolicyId })
        .from(residentAccessPoliciesTable).innerJoin(accessPoliciesTable, eq(residentAccessPoliciesTable.policyId, accessPoliciesTable.id))
        .where(inArray(residentAccessPoliciesTable.residentId, eligibleIds)) : [],
      eligibleIds.length ? db.select().from(credentialsTable).where(inArray(credentialsTable.residentId, eligibleIds)) : [],
    ]);
    const accountByResident = new Map(accounts.map((account) => [account.residentId, account.unifiUserId]));
    const owners = new Map<string, number[]>();
    for (const account of accounts) if (account.unifiUserId) owners.set(account.unifiUserId, [...(owners.get(account.unifiUserId) ?? []), account.residentId]);
    const emailOwners = new Map<string, number>();
    for (const resident of eligible) {
      const email = normalizeVerificationEmail(resident.email);
      if (email) emailOwners.set(email, (emailOwners.get(email) ?? 0) + 1);
    }
    const assignedByResident = new Map<number, typeof assignments>();
    for (const assignment of assignments) assignedByResident.set(assignment.residentId, [...(assignedByResident.get(assignment.residentId) ?? []), assignment]);
    const liveById = new Map(policies.map((policy) => [policy.id, policy]));
    // Name matching is only safe when exactly one policy on this target console
    // has that normalized name. IDs are preferred and always target-site IDs.
    const liveByName = new Map<string, UnifiPolicy | null>();
    for (const policy of policies) {
      const name = policy.name.trim().toLowerCase();
      liveByName.set(name, liveByName.has(name) ? null : policy);
    }
    const counts = zeroCounts();
    const reconciliation: Array<{ resident: Candidate; userId: string; status: VerificationStatus }> = [];
    let consecutivePolicyReadFailures = 0;
    let partialError: string | null = null;
    for (let residentIndex = 0; residentIndex < eligible.length; residentIndex++) {
      const resident = eligible[residentIndex]!;
      let assessment: Assessment;
      if (resident.hasPendingChanges) {
        assessment = { status: "pending_changes", detail: "Portal record has pending changes; this snapshot does not certify the current portal values." };
      } else {
        assessment = resolveVerificationIdentity(resident, accountByResident.get(resident.id) ?? null, users, owners, emailOwners);
        if (assessment.status === "verified") {
          const mapped = (assignedByResident.get(resident.id) ?? []).map((row) =>
            (row.unifiPolicyId && liveById.get(row.unifiPolicyId)) ?? liveByName.get(row.name.trim().toLowerCase()),
          ).filter((policy): policy is UnifiPolicy => !!policy);
          if (mapped.length === 0) {
            assessment = { ...assessment, ...assessVerificationPolicy(mapped, []) };
          } else {
            try {
              const confirmed = await client.getUserAccessPoliciesStrict(assessment.userId!);
              consecutivePolicyReadFailures = 0;
              assessment = { ...assessment, ...assessVerificationPolicy(mapped, confirmed) };
              const expected = credentials.filter((credential) => credential.residentId === resident.id);
              if (assessment.status === "verified" && expected.length > 0) {
                const current = await client.getUser(assessment.userId!);
                const envelope = { code: "SUCCESS", data: current };
                const unsupported = expected.some((c) => c.type === "mobile_app");
                const failed = expected.some((c) =>
                  c.type === "pin" ? !confirmsExpectedPinToken(envelope, assessment.userId!, c.pinValue ?? "") :
                  c.type === "nfc" ? !confirmsExpectedNfcToken(envelope, assessment.userId!, c.nfcToken ?? "") : false);
                if (unsupported || failed) {
                  assessment = { status: "unknown", detail: "Required credential read-back is unconfirmed or unsupported; this scan does not certify access. Review PIN/NFC/mobile provisioning." };
                  partialError ??= "Required credential evidence is incomplete.";
                }
              }
            } catch (error) {
              const message = error instanceof Error ? error.message : String(error);
              consecutivePolicyReadFailures++;
              partialError ??= `Policy read incomplete: ${message}`;
              assessment = {
                status: "unknown",
                detail: "Unknown: this user's explicit policy read failed; inventory presence is not treated as policy verification.",
              };
            }
          }
        }
      }
      const checkedAt = new Date();
      const storedUserId = accountByResident.get(resident.id) ?? null;
      if (shouldQueueReconciliation({ complete: true, status: assessment.status, storedUserId, eligible: true, unchanged: true })) {
        reconciliation.push({ resident, userId: storedUserId!, status: assessment.status });
      }
      await db.insert(consoleVerificationResultsTable).values({
        runId, residentId: resident.id, residentName: residentName(resident), status: assessment.status, detail: assessment.detail, checkedAt,
      }).onConflictDoUpdate({
        target: [consoleVerificationResultsTable.runId, consoleVerificationResultsTable.residentId],
        set: { status: assessment.status, detail: assessment.detail, checkedAt },
      });
      count(assessment.status, counts);
      await db.update(consoleVerificationRunsTable).set({
        processed: counts.verified + counts.missing + counts.policyMismatch + counts.identityUnmatched + counts.pendingChanges + counts.unknown,
        counts, heartbeatAt: new Date(),
      }).where(eq(consoleVerificationRunsTable.id, runId));
      if (consecutivePolicyReadFailures >= 3) {
        const remaining = eligible.slice(residentIndex + 1);
        if (remaining.length > 0) {
          await saveUnknownResults(
            runId,
            remaining,
            "Unknown: policy reads were circuit-broken after three consecutive failures; this is not evidence of missing console access.",
          );
          counts.unknown += remaining.length;
        }
        partialError ??= "Policy reads were circuit-broken after three consecutive failures.";
        await db.update(consoleVerificationRunsTable).set({
          processed: eligible.length, counts, heartbeatAt: new Date(),
        }).where(eq(consoleVerificationRunsTable.id, runId));
        break;
      }
    }
    if (counts.unknown > 0) {
      // The inventory was complete, so already checked rows remain valuable
      // evidence. This attempt is still not a complete snapshot and never
      // replaces the prior completed verification.
      await db.update(consoleVerificationRunsTable).set({
        status: "incomplete", phase: "incomplete", finishedAt: new Date(),
        processed: eligible.length, counts, error: partialError ?? "One or more policy reads were incomplete.",
        heartbeatAt: new Date(),
      }).where(eq(consoleVerificationRunsTable.id, runId));
    } else {
      await db.transaction(async (tx) => {
        for (const evidence of reconciliation) {
          // Serialize against edits/approval/archive, then compare snapshot age.
          const [current] = await tx.select().from(residentsTable)
            .where(eq(residentsTable.id, evidence.resident.id)).for("update");
          const eligibleNow = current && !current.archivedAt && !current.selfRegistered && !current.hasPendingChanges &&
            (current.residentType !== "tenant" || (!!current.leaseExpiresAt && current.leaseExpiresAt > new Date()));
          if (!eligibleNow || current.updatedAt.getTime() !== evidence.resident.updatedAt.getTime()) continue;
          await assertResidentNotMergeLocked(tx, current.id);
          const reason = `Reconciliation ${runId}: ${evidence.status}; queued for normal eligible re-push (no automatic push).`;
          const changed = await tx.update(residentUnifiAccountsTable).set({
            syncStatus: "not_synced", syncError: reason,
          }).where(and(
            eq(residentUnifiAccountsTable.residentId, current.id),
            eq(residentUnifiAccountsTable.siteId, site.id),
            eq(residentUnifiAccountsTable.unifiUserId, evidence.userId),
            eq(residentUnifiAccountsTable.syncStatus, "synced"),
            or(isNull(residentUnifiAccountsTable.syncedAt), lt(residentUnifiAccountsTable.syncedAt, startedAt)),
          )).returning({ id: residentUnifiAccountsTable.id });
          if (changed.length) await tx.update(residentsTable).set({ syncStatus: "not_synced", syncError: reason })
            .where(eq(residentsTable.id, current.id));
        }
        await tx.update(consoleVerificationRunsTable).set({
        status: "completed", phase: "completed", finishedAt: new Date(), lastVerifiedAt: new Date(),
        processed: eligible.length, counts, heartbeatAt: new Date(),
      }).where(eq(consoleVerificationRunsTable.id, runId));
      });
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.warn({ runId, siteId: site.id, err: message }, "Console verification incomplete");
    await finishIncomplete(runId, eligible, "incomplete", message);
  }
}

export async function startConsoleVerificationRun(siteId: number) {
  const population = await loadPopulation();
  const { eligible, excludedTotal } = population;
  const [site] = await db.select().from(unifiSitesTable)
    .where(and(eq(unifiSitesTable.id, siteId), eq(unifiSitesTable.isActive, true)));
  if (!site) throw new Error("Active UniFi site not found");
  const id = randomUUID();
  try {
    const [run] = await db.insert(consoleVerificationRunsTable).values({
      id, siteId, status: "running", phase: "queued", eligibleTotal: eligible.length, excludedTotal,
      counts: zeroCounts(),
    }).returning();
    // Do not await snapshot initialization: the 202 response remains immediate.
    // scan owns the immutable eligible population captured above.
    void runBackgroundOperation("console verification scan", () => scan(id, site, population)).catch(async (error) => {
      const message = error instanceof Error ? error.message : String(error);
      logger.error({ runId: id, err: message }, "Console verification worker crashed");
      await finishIncomplete(id, eligible, "failed", message);
    });
    return publicRun(run!);
  } catch (error) {
    if ((error as { code?: string }).code === "23505") return null;
    throw error;
  }
}

export async function latestRunForSite(siteId: number, completeOnly = false) {
  const rows = await db.select().from(consoleVerificationRunsTable).where(and(
    eq(consoleVerificationRunsTable.siteId, siteId),
    ...(completeOnly ? [eq(consoleVerificationRunsTable.status, "completed")] : []),
  )).orderBy(desc(consoleVerificationRunsTable.startedAt)).limit(1);
  return rows[0] ? publicRun(rows[0]) : null;
}

export async function isConsoleVerificationStale(
  _siteId: number,
  run: { lastVerifiedAt: Date | null; startedAt: Date } | null,
): Promise<boolean> {
  if (!run?.lastVerifiedAt || Date.now() - run.lastVerifiedAt.getTime() > 24 * 60 * 60 * 1000) return true;
  const changed = await db.select({ id: residentsTable.id }).from(residentsTable).where(and(
    // Changes occurring while the scan ran invalidate its portal-side snapshot;
    // use startedAt rather than finishedAt so they cannot hide inside the scan;
    // this includes an archive/unarchive transition.
    gt(residentsTable.updatedAt, run.startedAt),
  )).limit(1);
  return changed.length > 0;
}

export async function resultsForRun(siteId: number, runId?: string) {
  const where = runId
    ? and(eq(consoleVerificationRunsTable.siteId, siteId), eq(consoleVerificationRunsTable.id, runId))
    : and(eq(consoleVerificationRunsTable.siteId, siteId), eq(consoleVerificationRunsTable.status, "completed"));
  const runs = await db.select().from(consoleVerificationRunsTable).where(where)
    .orderBy(desc(consoleVerificationRunsTable.startedAt)).limit(1);
  const run = runs[0];
  if (!run) return { run: null, results: [] };
  const results = await db.select({
    residentId: consoleVerificationResultsTable.residentId,
    residentName: consoleVerificationResultsTable.residentName,
    status: consoleVerificationResultsTable.status,
    detail: consoleVerificationResultsTable.detail,
    checkedAt: consoleVerificationResultsTable.checkedAt,
  }).from(consoleVerificationResultsTable)
    .where(eq(consoleVerificationResultsTable.runId, run.id))
    .orderBy(consoleVerificationResultsTable.residentName);
  return { run: publicRun(run), results };
}