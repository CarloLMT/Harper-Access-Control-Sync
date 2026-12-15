import { Router, type IRouter } from "express";
import { and, eq, or, ne, isNull } from "drizzle-orm";
import {
  db,
  residentsTable as residents,
  residentUnifiAccountsTable as accounts,
  syncAccountClaimsTable as claims,
  syncCreationAttemptsTable as attempts,
  unifiSitesTable as sites,
  activityLogsTable,
} from "@workspace/db";
import {
  ReviewGateLinkParams,
  ConfirmGateLinkParams,
  ConfirmGateLinkBody,
} from "@workspace/api-zod";
import { createSiteClient } from "../lib/unifi";
import { assertResidentNotMergeLocked } from "../lib/duplicate-guards";
import { withSyncSiteLock } from "../lib/sync-site-lock";
import { creationIdentity } from "../lib/sync-allocation";
import { syncIdentityContacts } from "../lib/sync-identity";
import {
  findGateContacts,
  gateCandidate,
  selectedGateAccount,
} from "../lib/gate-link-review";

const router: IRouter = Router();
const path = "/residents/:id/sites/:siteId/account-link";
class ReviewError extends Error {}

async function unavailable(
  q: Pick<typeof db, "select">,
  id: number,
  siteId: number,
  userId: string,
) {
  const [other] = await q
    .select({ id: residents.id })
    .from(residents)
    .where(and(eq(residents.unifiUserId, userId), ne(residents.id, id)));
  if (other) return true;
  for (const table of [accounts, claims, attempts]) {
    const rows = await q
      .select({ owner: table.residentId, user: table.unifiUserId })
      .from(table)
      .where(
        and(
          eq(table.siteId, siteId),
          or(eq(table.unifiUserId, userId), eq(table.residentId, id)),
        ),
      );
    if (
      rows.some((row) => row.owner !== id || (row.user && row.user !== userId))
    )
      return true;
  }
  return false;
}

async function review(
  id: number,
  siteId: number,
  assertHeld?: () => Promise<void>,
) {
  const [person] = await db
    .select()
    .from(residents)
    .where(eq(residents.id, id));
  const [site] = await db
    .select()
    .from(sites)
    .where(and(eq(sites.id, siteId), eq(sites.isActive, true)));
  if (!person || person.archivedAt || !site)
    throw new ReviewError("Resident or gate is no longer active.");
  const [account] = await db
    .select()
    .from(accounts)
    .where(and(eq(accounts.residentId, id), eq(accounts.siteId, siteId)));
  const info = {
    name: `${person.firstName} ${person.lastName}`,
    ...syncIdentityContacts(person),
    siteName: site.name,
    siteSlug: site.slug,
  };
  if (account?.unifiUserId) return { ...info, linked: true, candidates: [] };
  const [attempt] = await db
    .select()
    .from(attempts)
    .where(and(eq(attempts.residentId, id), eq(attempts.siteId, siteId)));
  if (
    !account ||
    !attempt ||
    attempt.unifiUserId ||
    attempt.state === "confirmed"
  )
    throw new ReviewError(
      "No unresolved creation attempt for this gate. Refresh the resident’s Sites tab.",
    );
  const token = process.env[site.tokenEnvKey];
  if (!token) throw new ReviewError("Gate connection is not configured.");
  const client = createSiteClient(
    site.slug,
    token,
    site.bridgeHost ?? undefined,
    assertHeld,
  );
  const matches = await findGateContacts(person, client);
  const candidates = await Promise.all(
    matches.map(async (user) =>
      gateCandidate(
        person,
        siteId,
        user,
        await unavailable(db, id, siteId, user.id),
      ),
    ),
  );
  return { ...info, linked: false, candidates };
}

router.get(path, async (req, res) => {
  res.set("Cache-Control", "no-store");
  const p = ReviewGateLinkParams.safeParse(req.params);
  if (!p.success) {
    res.status(400).json({ error: "Invalid resident or gate." });
    return;
  }
  try {
    res.json(await review(p.data.id, p.data.siteId));
  } catch (error) {
    res.status(error instanceof ReviewError ? 409 : 503).json({
      error:
        error instanceof ReviewError
          ? error.message
          : "Could not verify the gate accounts. Retry the lookup.",
    });
  }
});

router.post(path, async (req, res) => {
  const p = ConfirmGateLinkParams.safeParse(req.params);
  const b = ConfirmGateLinkBody.safeParse(req.body);
  if (!p.success || !b.success) {
    res.status(400).json({ error: "Choose an account to link." });
    return;
  }
  const { id, siteId } = p.data;
  try {
    const receipt = await withSyncSiteLock(siteId, async (assertHeld) => {
      const fresh = await review(id, siteId, assertHeld);
      const selected = selectedGateAccount(fresh.candidates, b.data);
      if (!selected)
        throw new ReviewError(
          "Account changed, already linked, or reserved. Refresh the comparison.",
        );
      const unifiUserId = selected.accountId;
      await db.transaction(async (tx) => {
        const [person] = await tx
          .select()
          .from(residents)
          .where(eq(residents.id, id))
          .for("update");
        if (
          !person ||
          person.archivedAt ||
          person.mergedInto ||
          (person.residentType === "tenant" &&
            (!person.leaseExpiresAt || person.leaseExpiresAt <= new Date()))
        )
          throw new ReviewError("Resident is no longer eligible for access.");
        await assertResidentNotMergeLocked(tx, id);
        const [attempt] = await tx
          .select()
          .from(attempts)
          .where(and(eq(attempts.siteId, siteId), eq(attempts.residentId, id)))
          .for("update");
        if (
          !attempt ||
          attempt.unifiUserId ||
          attempt.state === "confirmed" ||
          ![
            creationIdentity(person).fingerprint,
            creationIdentity(person, { includeHouseholdPartner: true })
              .fingerprint,
          ].includes(attempt.fingerprint) ||
          `${person.firstName} ${person.lastName}` !== fresh.name ||
          syncIdentityContacts(person).email !== fresh.email ||
          syncIdentityContacts(person).phone !== fresh.phone
        )
          throw new ReviewError(
            "Resident details changed. Refresh before linking.",
          );
        if (await unavailable(tx, id, siteId, unifiUserId))
          throw new ReviewError("This account is already reserved.");
        await tx
          .insert(claims)
          .values({ siteId, residentId: id, unifiUserId })
          .onConflictDoNothing();
        const [claim] = await tx
          .select()
          .from(claims)
          .where(
            and(eq(claims.siteId, siteId), eq(claims.unifiUserId, unifiUserId)),
          );
        if (claim?.residentId !== id)
          throw new ReviewError("This account belongs to another profile.");
        const updated = await tx
          .update(accounts)
          .set({ unifiUserId, syncStatus: "pending", syncError: null })
          .where(
            and(
              eq(accounts.siteId, siteId),
              eq(accounts.residentId, id),
              isNull(accounts.unifiUserId),
            ),
          )
          .returning({ id: accounts.id });
        if (updated.length !== 1)
          throw new ReviewError("Gate record changed. Refresh before linking.");
        await tx
          .update(attempts)
          .set({ state: "confirmed", unifiUserId, updatedAt: new Date() })
          .where(and(eq(attempts.siteId, siteId), eq(attempts.residentId, id)));
        await tx
          .update(residents)
          .set({ hasPendingChanges: true })
          .where(eq(residents.id, id));
        await tx.insert(activityLogsTable).values({
          entityType: "resident",
          entityId: id,
          entityName: fresh.name,
          action: "updated",
          status: "success",
          performedBy: req.authUser?.username,
          message: `Staff confirmed ${fresh.siteName} account ${unifiUserId}. Sync pending.`,
        });
        await assertHeld();
      });
      return { siteSlug: fresh.siteSlug };
    });
    res.json(receipt);
  } catch (error) {
    res.status(error instanceof ReviewError ? 409 : 503).json({
      error:
        error instanceof ReviewError
          ? error.message
          : "Could not confirm the link. Refresh to check its status.",
    });
  }
});
export default router;
