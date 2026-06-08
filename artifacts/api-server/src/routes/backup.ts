import { Router, type IRouter } from "express";
import multer from "multer";
import * as archiverModule from "archiver";
const archiver = archiverModule as unknown as (format: string, options?: archiverModule.ArchiverOptions) => archiverModule.Archiver;
import {
  listBackups, createBackup, downloadBackup,
  streamAllBackupsAsZip, streamSingleBackupAsZip,
  restoreFromSqlGz, restoreFromZip,
} from "../lib/backup";

const router: IRouter = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 500 * 1024 * 1024 } });

router.get("/backup/list", async (req, res): Promise<void> => {
  try {
    res.json({ backups: await listBackups() });
  } catch (err) {
    req.log.error({ err }, "Failed to list backups");
    res.status(500).json({ error: "Could not list backups" });
  }
});

router.post("/backup/create", async (req, res): Promise<void> => {
  try {
    req.log.info("Manual backup triggered");
    res.json({ ok: true, ...(await createBackup()) });
  } catch (err) {
    req.log.error({ err }, "Manual backup failed");
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// Legacy raw .sql.gz download (kept for internal use)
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

// Per-backup zip download
router.get("/backup/:key/download-zip", async (req, res): Promise<void> => {
  try {
    const archive = archiver("zip", { zlib: { level: 1 } });
    archive.on("error", (err: Error) => {
      req.log.error({ err }, "Zip archive error");
      if (!res.headersSent) res.status(500).json({ error: "Archive error" });
    });
    const zipName = await streamSingleBackupAsZip(req.params.key, archive);
    res.setHeader("Content-Type", "application/zip");
    res.setHeader("Content-Disposition", `attachment; filename="${zipName}"`);
    archive.pipe(res);
    await archive.finalize();
  } catch (err) {
    req.log.error({ err }, "Per-backup zip download failed");
    const msg = err instanceof Error ? err.message : String(err);
    if (!res.headersSent) res.status(msg === "Backup not found" ? 404 : 400).json({ error: msg });
  }
});

// Download all backups as one zip
router.get("/backup/download-all", async (req, res): Promise<void> => {
  try {
    const backups = await listBackups();
    if (backups.length === 0) { res.status(404).json({ error: "No backups to download" }); return; }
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

// Restore from .zip or .sql.gz
router.post("/backup/restore", upload.single("file"), async (req, res): Promise<void> => {
  try {
    const file = req.file;
    if (!file) { res.status(400).json({ error: "No file uploaded" }); return; }
    const name = file.originalname.toLowerCase();
    if (!name.endsWith(".zip") && !name.endsWith(".sql.gz")) {
      res.status(400).json({ error: "File must be a .zip or .sql.gz backup" });
      return;
    }
    req.log.warn({ filename: file.originalname, bytes: file.size }, "Database restore initiated");
    if (name.endsWith(".zip")) {
      await restoreFromZip(file.buffer);
    } else {
      await restoreFromSqlGz(file.buffer);
    }
    req.log.warn({ filename: file.originalname }, "Database restore complete");
    res.json({ ok: true, message: "Database restored successfully" });
  } catch (err) {
    req.log.error({ err }, "Restore failed");
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

export default router;
