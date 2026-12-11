import { Router, type IRouter } from "express";
import { desc, eq } from "drizzle-orm";
import { db, possibleDuplicatesTable } from "@workspace/db";
import { ListPossibleDuplicatesQueryParams, DismissPossibleDuplicateParams } from "@workspace/api-zod";

const router: IRouter = Router();

router.get("/possible-duplicates", async (req, res): Promise<void> => {
  const parsed = ListPossibleDuplicatesQueryParams.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const status = parsed.data.status ?? "open";
  const rows = await db.select().from(possibleDuplicatesTable)
    .where(status === "all" ? undefined : eq(possibleDuplicatesTable.status, status))
    .orderBy(desc(possibleDuplicatesTable.createdAt))
    .limit(500);
  res.json(rows);
});

router.post("/possible-duplicates/:id/dismiss", async (req, res): Promise<void> => {
  const params = DismissPossibleDuplicateParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }
  const [row] = await db.update(possibleDuplicatesTable)
    .set({ status: "dismissed", reviewedBy: req.authUser?.displayName ?? null, reviewedAt: new Date() })
    .where(eq(possibleDuplicatesTable.id, params.data.id))
    .returning();
  if (!row) {
    res.status(404).json({ error: "Entry not found" });
    return;
  }
  res.json(row);
});

export default router;
