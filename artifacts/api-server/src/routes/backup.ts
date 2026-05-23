import { Router, type IRouter } from "express";
import { listBackups, createBackup, downloadBackup } from "../lib/backup";

const router: IRouter = Router();

router.get("/backup/list", async (req, res): Promise<void> => {
  try {
    const backups = await listBackups();
    res.json({ backups });
  } catch (err) {
    req.log.error({ err }, "Failed to list backups");
    res.status(500).json({ error: "Could not list backups" });
  }
});

router.post("/backup/create", async (req, res): Promise<void> => {
  try {
    req.log.info("Manual backup triggered");
    const result = await createBackup();
    res.json({ ok: true, ...result });
  } catch (err) {
    req.log.error({ err }, "Manual backup failed");
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

router.get("/backup/:key/download", async (req, res): Promise<void> => {
  try {
    const { stream, name, sizeBytes } = await downloadBackup(req.params.key);
    res.setHeader("Content-Type", "application/gzip");
    res.setHeader("Content-Disposition", `attachment; filename="${name}"`);
    if (sizeBytes > 0) res.setHeader("Content-Length", String(sizeBytes));
    stream.pipe(res);
    stream.on("error", (err) => {
      req.log.error({ err }, "Backup download stream error");
      if (!res.headersSent) res.status(500).json({ error: "Stream error" });
    });
  } catch (err) {
    req.log.error({ err }, "Backup download failed");
    const msg = err instanceof Error ? err.message : String(err);
    res.status(msg === "Backup not found" ? 404 : 400).json({ error: msg });
  }
});

export default router;
