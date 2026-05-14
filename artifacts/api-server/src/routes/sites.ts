import { Router, type IRouter } from "express";
import { eq } from "drizzle-orm";
import { db, unifiSitesTable, insertUnifiSiteSchema } from "@workspace/db";
import { createSiteClient } from "../lib/unifi";

const router: IRouter = Router();

// GET /sites
router.get("/sites", async (_req, res): Promise<void> => {
  const sites = await db.select().from(unifiSitesTable).orderBy(unifiSitesTable.name);
  res.json(sites);
});

// POST /sites
router.post("/sites", async (req, res): Promise<void> => {
  const parsed = insertUnifiSiteSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const [site] = await db.insert(unifiSitesTable).values(parsed.data).returning();
  res.status(201).json(site);
});

// GET /sites/:id
router.get("/sites/:id", async (req, res): Promise<void> => {
  const [site] = await db.select().from(unifiSitesTable).where(eq(unifiSitesTable.id, Number(req.params.id)));
  if (!site) { res.status(404).json({ error: "Site not found" }); return; }
  res.json(site);
});

// PUT /sites/:id
router.put("/sites/:id", async (req, res): Promise<void> => {
  const [existing] = await db.select().from(unifiSitesTable).where(eq(unifiSitesTable.id, Number(req.params.id)));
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
router.delete("/sites/:id", async (req, res): Promise<void> => {
  const [existing] = await db.select().from(unifiSitesTable).where(eq(unifiSitesTable.id, Number(req.params.id)));
  if (!existing) { res.status(404).json({ error: "Site not found" }); return; }
  await db.delete(unifiSitesTable).where(eq(unifiSitesTable.id, existing.id));
  res.status(204).end();
});

// POST /sites/:id/test — probe connection to this controller
router.post("/sites/:id/test", async (req, res): Promise<void> => {
  const [site] = await db.select().from(unifiSitesTable).where(eq(unifiSitesTable.id, Number(req.params.id)));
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
