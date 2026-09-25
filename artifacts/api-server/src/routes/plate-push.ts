import { Router, type IRouter } from "express";
import { loadPlateRows, previewPlatePush, startPlatePush, plateProgress, cancelPlatePush } from "../lib/plate-push";
const router: IRouter = Router();
router.get("/plate-push", async (req, res): Promise<void> => {
  const gate = req.query.gate ?? "East";
  if (gate !== "East" && gate !== "West") { res.status(400).json({ error: "Choose East or West gate" }); return; }
  try {
    const { rows, cohort } = await loadPlateRows();
    res.json({ cohort, rows: rows.filter(row => row.siteLabel === gate), checkedAt: new Date().toISOString() });
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("Plate Push safety schema")) {
      res.status(503).json({ error: error.message }); return;
    }
    throw error;
  }
});
router.get("/plate-push/progress", async (_req, res): Promise<void> => { res.json(await plateProgress()); });
router.post("/plate-push/preview", async (req, res): Promise<void> => {
  if (!req.body || Object.keys(req.body).some(k => k !== "rowKeys")) { res.status(400).json({ error: "Expected rowKeys only" }); return; }
  try { res.json(await previewPlatePush(req.body.rowKeys, req.authUser!.userId)); }
  catch (error) { res.status(400).json({ error: error instanceof Error && /^(Select|Too many|Plate Push safety schema)/.test(error.message) ? error.message : "Unable to safely load current plate data" }); }
});
router.post("/plate-push/start", async (req, res): Promise<void> => {
  if (!req.body || Object.keys(req.body).some(k => !["rowKeys", "previewToken"].includes(k))) { res.status(400).json({ error: "Expected rowKeys and previewToken only" }); return; }
  try { res.status(202).json(await startPlatePush(req.body.rowKeys, req.body.previewToken, req.authUser!.userId, req.authUser!.username)); }
  catch (error) { res.status(409).json({ error: error instanceof Error && /^(Select|Preview|Database|Selection|A full sync|A duplicate|Plate Push safety schema)/.test(error.message) ? error.message : "Plate-only start blocked; verify database, audit storage and gate configuration" }); }
});
router.post("/plate-push/cancel", async (req, res): Promise<void> => {
  try { res.json(await cancelPlatePush(req.authUser!.username)); }
  catch { res.status(409).json({ error: "No running plate-only job could be cancelled" }); }
});
export default router;