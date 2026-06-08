import { Router, type IRouter } from "express";
import multer from "multer";
import * as archiverModule from "archiver";
const archiver = archiverModule as unknown as (format: string, options?: archiverModule.ArchiverOptions) => archiverModule.Archiver;
import { listBackups, createBackup, downloadBackup, streamAllBackupsAsZip, restoreFromSqlGz } from "../lib/backup";

const router: IRouter = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 500 * 1024 * 1024 } });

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

router.get("/backup/download-all", async (req, res): Promise<void> => {
  try {
    const backups = await listBackups();
    if (backups.length === 0) {
      res.status(404).json({ error: "No backups to download" });
      return;
    }
    const date = new Date().toISOString().slice(0, 10);
    res.setHeader("Content-Type", "application/zip");
    res.setHeader("Content-Disposition", `attachment; filename="backups-${date}.zip"`);

    const archive = archiver("zip", { zlib: { level: 1 } });
    archive.on("error", (err: Error) => {
      req.log.error({ err }, "Zip archive error");
      if (!res.headersSent) res.status(500).json({ error: "Archive error" });
    });
    archive.pipe(res);
    await streamAllBackupsAsZip(archive);
    await archive.finalize();
  } catch (err) {
    req.log.error({ err }, "Download-all failed");
    if (!res.headersSent) res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

router.post("/backup/restore", upload.single("file"), async (req, res): Promise<void> => {
  try {
    const file = req.file;
    if (!file) {
      res.status(400).json({ error: "No file uploaded" });
      return;
    }
    if (!file.originalname.endsWith(".sql.gz") && file.mimetype !== "application/gzip") {
      res.status(400).json({ error: "File must be a .sql.gz backup" });
      return;
    }
    req.log.warn({ filename: file.originalname, bytes: file.size }, "Database restore initiated");
    await restoreFromSqlGz(file.buffer);
    req.log.warn({ filename: file.originalname }, "Database restore complete");
    res.json({ ok: true, message: "Database restored successfully" });
  } catch (err) {
    req.log.error({ err }, "Restore failed");
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

export default router;
