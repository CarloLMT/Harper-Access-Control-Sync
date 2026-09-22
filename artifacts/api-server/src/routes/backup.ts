import { Router, type IRouter } from "express";
import multer from "multer";
import { ZipArchive } from "archiver";
import {
  listBackups, createBackup, downloadBackup,
  streamAllBackupsAsZip, streamSingleBackupAsZip,
} from "../lib/backup";
import { canReplaceDevelopmentDatabase } from "../lib/dev-backup-replacement";
import { queueDevelopmentRestore } from "../lib/dev-restore-job";
import { requireAuth, requireStaff } from "../middleware/auth";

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
    const archive = new ZipArchive({ zlib: { level: 1 } });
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
    const archive = new ZipArchive({ zlib: { level: 1 } });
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

// Automatic overwrite is deliberately development-only; production never reaches upload.
router.post("/backup/restore", requireAuth, requireStaff, (req, res, next): void => {
  if (!canReplaceDevelopmentDatabase()) {
    res.status(403).json({ error: "Database replacement is disabled outside development." });
    return;
  }
  next();
}, upload.single("file"), async (req, res): Promise<void> => {
  try {
    if (req.body?.confirmation !== "REPLACE DEVELOPMENT") {
      res.status(400).json({ error: "Type REPLACE DEVELOPMENT to confirm replacing all development data." });
      return;
    }
    const file = req.file;
    if (!file) { res.status(400).json({ error: "No file uploaded" }); return; }
    const name = file.originalname.toLowerCase();
    if (!name.endsWith(".zip") && !name.endsWith(".sql.gz")) {
      res.status(400).json({ error: "File must be a .zip or .sql.gz backup" });
      return;
    }
    const jobId = queueDevelopmentRestore(req.authUser!, file.buffer, name, res);
    res.status(202).json({ jobId });
  } catch (err) {
    res.status(409).json({ error: err instanceof Error ? err.message : "Restore could not start." });
  }
});

export default router;
