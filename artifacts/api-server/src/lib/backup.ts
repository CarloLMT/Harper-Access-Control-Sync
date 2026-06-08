/**
 * Database backup service — pg_dump → gzip → GCS Object Storage
 *
 * Backups are stored as `backups/backup-YYYY-MM-DD-HHmmss.sql.gz` in the
 * DEFAULT_OBJECT_STORAGE_BUCKET_ID bucket. The 14 most recent backups are
 * retained; older ones are pruned automatically after each successful backup.
 *
 * Runs daily on a schedule (startBackupScheduler). Can also be triggered
 * manually via the /api/backup/create endpoint.
 */

import { spawn } from "child_process";
import { createGzip } from "zlib";
import { Storage as GCSStorage } from "@google-cloud/storage";
import { logger } from "./logger";

const SIDECAR = "http://127.0.0.1:1106";
const BACKUP_PREFIX = "backups/";
const MAX_BACKUPS = 14;
const BACKUP_INTERVAL_MS = 24 * 60 * 60 * 1000;

function getStorage() {
  return new GCSStorage({
    credentials: {
      audience: "replit",
      subject_token_type: "access_token",
      token_url: `${SIDECAR}/token`,
      type: "external_account",
      credential_source: {
        url: `${SIDECAR}/credential`,
        format: { type: "json", subject_token_field_name: "access_token" },
      },
      universe_domain: "googleapis.com",
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any,
    projectId: "",
  });
}

function getBucket() {
  const id = process.env.DEFAULT_OBJECT_STORAGE_BUCKET_ID;
  if (!id) throw new Error("DEFAULT_OBJECT_STORAGE_BUCKET_ID not set — provision Object Storage first");
  return getStorage().bucket(id);
}

function timestamp(): string {
  const n = new Date();
  const p = (x: number) => String(x).padStart(2, "0");
  return `${n.getUTCFullYear()}-${p(n.getUTCMonth() + 1)}-${p(n.getUTCDate())}-${p(n.getUTCHours())}${p(n.getUTCMinutes())}${p(n.getUTCSeconds())}`;
}

export interface BackupEntry {
  key: string;
  name: string;
  createdAt: string;
  sizeBytes: number;
}

export async function listBackups(): Promise<BackupEntry[]> {
  const [files] = await getBucket().getFiles({ prefix: BACKUP_PREFIX });
  return files
    .filter((f) => f.name.endsWith(".sql.gz"))
    .map((f) => ({
      key: Buffer.from(f.name).toString("base64url"),
      name: f.name.slice(BACKUP_PREFIX.length),
      createdAt: String(f.metadata.timeCreated ?? ""),
      sizeBytes: Number(f.metadata.size ?? 0),
    }))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

async function pruneOldBackups(): Promise<void> {
  const [files] = await getBucket().getFiles({ prefix: BACKUP_PREFIX });
  const sorted = files
    .filter((f) => f.name.endsWith(".sql.gz"))
    .sort((a, b) =>
      String(b.metadata.timeCreated ?? "").localeCompare(String(a.metadata.timeCreated ?? ""))
    );
  const toDelete = sorted.slice(MAX_BACKUPS);
  if (toDelete.length === 0) return;
  logger.info({ count: toDelete.length }, "Pruning old backups");
  await Promise.all(toDelete.map((f) => f.delete()));
}

export async function createBackup(): Promise<{ name: string; sizeBytes: number }> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL is not set");

  const fileName = `${BACKUP_PREFIX}backup-${timestamp()}.sql.gz`;
  const file = getBucket().file(fileName);

  logger.info({ fileName }, "Starting database backup (pg_dump)");

  await new Promise<void>((resolve, reject) => {
    const pg = spawn("pg_dump", ["--no-password", "--format=plain", databaseUrl], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    const gz = createGzip({ level: 6 });
    const upload = file.createWriteStream({ contentType: "application/gzip", resumable: false });

    let pgCode: number | null = null;
    const stderrLines: string[] = [];

    pg.stderr.on("data", (d: Buffer) => stderrLines.push(d.toString().trim()));
    pg.on("error", (err) => reject(new Error(`pg_dump failed to start: ${err.message}`)));
    pg.on("close", (code) => {
      pgCode = code;
      if (code !== 0) {
        gz.destroy(new Error(`pg_dump exited ${code}: ${stderrLines.join(" ")}`));
      }
    });

    gz.on("error", (err) => { upload.destroy(err); reject(err); });
    upload.on("error", reject);
    upload.on("finish", () => {
      if (pgCode !== null && pgCode !== 0) {
        reject(new Error(`pg_dump exited ${pgCode}: ${stderrLines.join(" ")}`));
      } else {
        resolve();
      }
    });

    pg.stdout.pipe(gz).pipe(upload);
  });

  const [meta] = await file.getMetadata();
  const sizeBytes = Number(meta.size ?? 0);
  const name = fileName.slice(BACKUP_PREFIX.length);

  logger.info({ fileName, sizeBytes }, "Backup complete — uploaded to object storage");

  await pruneOldBackups().catch((err) =>
    logger.warn({ err }, "Backup prune failed (non-fatal)")
  );

  return { name, sizeBytes };
}

export async function downloadBackup(
  key: string
): Promise<{ stream: NodeJS.ReadableStream; name: string; sizeBytes: number }> {
  const filePath = Buffer.from(key, "base64url").toString();
  if (!filePath.startsWith(BACKUP_PREFIX) || !filePath.endsWith(".sql.gz")) {
    throw new Error("Invalid backup key");
  }
  const file = getBucket().file(filePath);
  const [exists] = await file.exists();
  if (!exists) throw new Error("Backup not found");
  const [meta] = await file.getMetadata();
  return {
    stream: file.createReadStream(),
    name: filePath.slice(BACKUP_PREFIX.length),
    sizeBytes: Number(meta.size ?? 0),
  };
}

export async function streamAllBackupsAsZip(
  archive: import("archiver").Archiver
): Promise<void> {
  const backups = await listBackups();
  for (const backup of backups) {
    const filePath = Buffer.from(backup.key, "base64url").toString();
    const file = getBucket().file(filePath);
    archive.append(file.createReadStream(), { name: backup.name });
  }
}

export async function streamSingleBackupAsZip(
  key: string,
  archive: import("archiver").Archiver
): Promise<string> {
  const filePath = Buffer.from(key, "base64url").toString();
  if (!filePath.startsWith(BACKUP_PREFIX) || !filePath.endsWith(".sql.gz")) {
    throw new Error("Invalid backup key");
  }
  const file = getBucket().file(filePath);
  const [exists] = await file.exists();
  if (!exists) throw new Error("Backup not found");
  const name = filePath.slice(BACKUP_PREFIX.length);
  archive.append(file.createReadStream(), { name });
  return name.replace(/\.sql\.gz$/, ".zip");
}

async function runPsqlRestore(sqlStream: NodeJS.ReadableStream): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL is not set");
  const { spawn } = await import("child_process");
  await new Promise<void>((resolve, reject) => {
    const psql = spawn("psql", [databaseUrl], { stdio: ["pipe", "pipe", "pipe"] });
    const errLines: string[] = [];
    psql.stderr.on("data", (d: Buffer) => errLines.push(d.toString().trim()));
    psql.on("error", (err) => reject(new Error(`psql failed to start: ${err.message}`)));
    psql.on("close", (code) => {
      if (code !== 0) reject(new Error(`psql exited ${code}: ${errLines.join(" ")}`));
      else resolve();
    });
    sqlStream.on("error", (err) => { psql.stdin.destroy(); reject(err); });
    sqlStream.pipe(psql.stdin);
  });
}

export async function restoreFromSqlGz(buffer: Buffer): Promise<void> {
  const { createGunzip } = await import("zlib");
  const { Readable } = await import("stream");
  const gz = createGunzip();
  Readable.from(buffer).pipe(gz);
  await runPsqlRestore(gz);
}

export async function restoreFromZip(buffer: Buffer): Promise<void> {
  const AdmZip = (await import("adm-zip")).default;
  const zip = new AdmZip(buffer);
  const entries = zip.getEntries().filter((e) => e.entryName.endsWith(".sql.gz"));
  if (entries.length === 0) throw new Error("No .sql.gz file found inside the zip archive");
  const sqlGzBuffer = entries[0].getData();
  await restoreFromSqlGz(sqlGzBuffer);
}

let schedulerStarted = false;

export function startBackupScheduler(): void {
  if (schedulerStarted) return;
  schedulerStarted = true;

  const run = () =>
    createBackup().catch((err) =>
      logger.error({ err }, "Scheduled backup failed")
    );

  const msUntilMidnight = (() => {
    const now = new Date();
    const midnight = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
    return midnight.getTime() - now.getTime();
  })();

  setTimeout(() => {
    void run();
    setInterval(() => void run(), BACKUP_INTERVAL_MS);
  }, msUntilMidnight);

  logger.info(
    { nextBackupInMs: msUntilMidnight, retainCount: MAX_BACKUPS },
    "Backup scheduler started — first backup at next UTC midnight"
  );
}
