import { Router, type IRouter } from "express";
import { eq } from "drizzle-orm";
import { db, unifiSitesTable, insertUnifiSiteSchema } from "@workspace/db";
import { createSiteClient } from "../lib/unifi";
import { requireStaff } from "../middleware/auth";
import { isBuiltinAdmin } from "../lib/admin-access";

const router: IRouter = Router();

// GET /sites — board + staff (needed for report site-filter)
router.get("/sites", async (req, res): Promise<void> => {
  const sites = await db.select().from(unifiSitesTable).orderBy(unifiSitesTable.name);
  res.json(isBuiltinAdmin(req.authUser) ? sites : sites.map(({ id, name, slug, isActive }) => ({ id, name, slug, isActive })));
});

// GET /sites/:id — board + staff (read-only detail)
router.get("/sites/:id", async (req, res): Promise<void> => {
  const [site] = await db
    .select()
    .from(unifiSitesTable)
    .where(eq(unifiSitesTable.id, Number(req.params["id"])));
  if (!site) { res.status(404).json({ error: "Site not found" }); return; }
  res.json(site);
});

// ─── Staff-only mutations ─────────────────────────────────────────────────────

// POST /sites
router.post("/sites", requireStaff, async (req, res): Promise<void> => {
  const parsed = insertUnifiSiteSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const [site] = await db.insert(unifiSitesTable).values(parsed.data).returning();
  res.status(201).json(site);
});

// PUT /sites/:id
router.put("/sites/:id", requireStaff, async (req, res): Promise<void> => {
  const [existing] = await db
    .select()
    .from(unifiSitesTable)
    .where(eq(unifiSitesTable.id, Number(req.params["id"])));
  if (!existing) { res.status(404).json({ error: "Site not found" }); return; }

  const parsed = insertUnifiSiteSchema.partial().safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const [updated] = await db
    .update(unifiSitesTable)
    .set({ ...parsed.data, updatedAt: new Date() })
    .where(eq(unifiSitesTable.id, existing.id))
    .returning();
  res.json(updated);
});

// DELETE /sites/:id
router.delete("/sites/:id", requireStaff, async (req, res): Promise<void> => {
  const [existing] = await db
    .select()
    .from(unifiSitesTable)
    .where(eq(unifiSitesTable.id, Number(req.params["id"])));
  if (!existing) { res.status(404).json({ error: "Site not found" }); return; }
  await db.delete(unifiSitesTable).where(eq(unifiSitesTable.id, existing.id));
  res.status(204).end();
});

// POST /sites/:id/test — probe connection (staff only)
router.post("/sites/:id/test", requireStaff, async (req, res): Promise<void> => {
  const [site] = await db
    .select()
    .from(unifiSitesTable)
    .where(eq(unifiSitesTable.id, Number(req.params["id"])));
  if (!site) { res.status(404).json({ error: "Site not found" }); return; }

  const token = process.env[site.tokenEnvKey];
  if (!token) {
    res.json({
      connected: false,
      message: `Token env var "${site.tokenEnvKey}" is not set. Add it to Secrets.`,
      siteId: site.id,
      siteName: site.name,
    });
    return;
  }

  const client = createSiteClient(site.slug, token, site.bridgeHost ?? undefined);
  const result = await client.probe();
  res.json({ ...result, siteId: site.id, siteName: site.name });
});

export default router;
