/**
 * Database backup service — pg_dump → gzip → GCS Object Storage
 *
 * New backups and rolling retention are isolated by deployment environment.
 * Mixed historical backups are copied to a durable legacy history, never pruned.
 *
 * Runs daily on a schedule (startBackupScheduler). Can also be triggered
 * manually via the /api/backup/create endpoint.
 */

import { spawn } from "child_process";
import { randomUUID } from "crypto";
import { createGzip } from "zlib";
import { Storage as GCSStorage } from "@google-cloud/storage";
import { logger } from "./logger";
import { runBackgroundOperation } from "./dev-maintenance";
import { backupEnvironment, backupPrefix, backupRelativeName, isRetainedBackup,
  ORIGINAL_BACKUP_PREFIX, LEGACY_BACKUP_PREFIX } from "./backup-scope";

const SIDECAR = "http://127.0.0.1:1106";
const BACKUP_PREFIX = backupPrefix();
const RECOVERY_PREFIX = `${BACKUP_PREFIX}recovery/`;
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
  scope: "development" | "production" | "legacy";
}

// Copy, never move: the previous deployment may still write/prune backups/.
// Repeated calls discover any late arrivals without overwriting preserved copies.
export async function preserveLegacyBackups(): Promise<number> {
  const bucket = getBucket();
  const [files] = await bucket.getFiles({ prefix: ORIGINAL_BACKUP_PREFIX });
  let copied = 0;
  for (const source of files) {
    if (!source.name.endsWith(".sql.gz")) continue;
    const destination = bucket.file(LEGACY_BACKUP_PREFIX + source.name.slice(ORIGINAL_BACKUP_PREFIX.length));
    backupRelativeName(destination.name);
    const [exists] = await destination.exists();
    if (exists) continue;
    try {
      await source.copy(destination, {
        preconditionOpts: { ifGenerationMatch: 0 },
        metadata: { legacyCreatedAt: String(source.metadata.timeCreated ?? "") },
      });
      const [metadata] = await destination.getMetadata();
      if (String(metadata.size) !== String(source.metadata.size) ||
          metadata.crc32c !== source.metadata.crc32c) {
        throw new Error("Legacy backup preservation verification failed.");
      }
      copied++;
    } catch (error) {
      // Concurrent dev/prod preservation: another writer already copied it.
      if ((error as { code?: number }).code !== 412) throw error;
    }
  }
  return copied;
}

export async function listBackups(): Promise<BackupEntry[]> {
  await preserveLegacyBackups();
  const [[current], [legacy]] = await Promise.all([
    getBucket().getFiles({ prefix: BACKUP_PREFIX }),
    getBucket().getFiles({ prefix: LEGACY_BACKUP_PREFIX }),
  ]);
  return [...current, ...legacy]
    .filter((f) => f.name.endsWith(".sql.gz"))
    .map((f) => ({
      key: Buffer.from(f.name).toString("base64url"),
      name: backupRelativeName(f.name),
      scope: f.name.startsWith(LEGACY_BACKUP_PREFIX) ? "legacy" as const : backupEnvironment(),
      createdAt: String(f.metadata.metadata?.legacyCreatedAt ?? f.metadata.timeCreated ?? ""),
      sizeBytes: Number(f.metadata.size ?? 0),
    }))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

async function pruneOldBackups(): Promise<void> {
  const [files] = await getBucket().getFiles({ prefix: BACKUP_PREFIX });
  const sorted = files
    // Recovery safety copies are deliberately durable and never participate
    // in the rolling scheduled/manual-backup retention window.
    .filter((f) => isRetainedBackup(f.name))
    .sort((a, b) =>
      String(b.metadata.timeCreated ?? "").localeCompare(String(a.metadata.timeCreated ?? ""))
    );
  const toDelete = sorted.slice(MAX_BACKUPS);
  if (toDelete.length === 0) return;
  logger.info({ count: toDelete.length }, "Pruning old backups");
  await Promise.all(toDelete.map((f) => f.delete()));
}

export interface CreateBackupOptions {
  purpose?: "standard" | "recovery";
  /** Server-owned pg_export_snapshot token; caller keeps its transaction open. */
  snapshot?: string;
}

export async function createBackup(
  options: CreateBackupOptions = {},
): Promise<{ name: string; sizeBytes: number }> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL is not set");
  await preserveLegacyBackups();

  const recovery = options.purpose === "recovery";
  const fileName = recovery
    ? `${RECOVERY_PREFIX}recover-${timestamp()}-${randomUUID()}.sql.gz`
    : `${BACKUP_PREFIX}backup-${timestamp()}.sql.gz`;
  const file = getBucket().file(fileName);

  logger.info({ fileName }, "Starting database backup (pg_dump)");

  let sizeBytes: number;
  try {
    await new Promise<void>((resolve, reject) => {
      if (options.snapshot && !/^[0-9A-Fa-f-]+$/.test(options.snapshot)) {
        reject(new Error("Invalid exported backup snapshot.")); return;
      }
      const pg = spawn("pg_dump", ["--no-password", "--format=plain",
        ...(options.snapshot ? [`--snapshot=${options.snapshot}`] : []), databaseUrl], {
        stdio: ["ignore", "pipe", "pipe"],
      });
      const gz = createGzip({ level: 6 });
      const upload = file.createWriteStream({ contentType: "application/gzip", resumable: false });
      let dumpComplete = false;
      let uploadComplete = false;
      let settled = false;
      const fail = (message: string) => {
        if (settled) return;
        settled = true;
        pg.kill();
        gz.destroy();
        upload.destroy();
        reject(new Error(message));
      };
      const succeedIfComplete = () => {
        if (!settled && dumpComplete && uploadComplete) {
          settled = true;
          resolve();
        }
      };

      // Drain but never retain/log pg_dump output: it can contain object names.
      pg.stderr!.resume();
      pg.on("error", () => fail("Database backup process could not start."));
      pg.on("close", (code) => {
        if (code !== 0) {
          fail(`Database backup process failed (exit ${code ?? "signal"}).`);
          return;
        }
        dumpComplete = true;
        succeedIfComplete();
      });
      gz.on("error", () => fail("Database backup compression failed."));
      upload.on("error", () => fail("Database backup upload failed."));
      upload.on("finish", () => {
        uploadComplete = true;
        succeedIfComplete();
      });
      pg.stdout!.pipe(gz).pipe(upload);
    });

    const [meta] = await file.getMetadata();
    sizeBytes = Number(meta.size ?? 0);
    if (sizeBytes <= 0) throw new Error("Database backup upload completed without content.");
  } catch {
    // A failed stream can still leave a partial object. Never retain or prune
    // around such an object, and do not expose provider/subprocess details.
    await file.delete({ ignoreNotFound: true }).catch(() => undefined);
    throw new Error("Database backup did not complete; any partial upload was removed.");
  }

  const name = fileName.slice(BACKUP_PREFIX.length);

  logger.info({ fileName, sizeBytes }, "Backup complete — uploaded to object storage");

  if (!recovery) {
    await pruneOldBackups().catch((err) =>
      logger.warn({ err }, "Backup prune failed (non-fatal)")
    );
  }

  return { name, sizeBytes };
}

export async function downloadBackup(
  key: string
): Promise<{ stream: NodeJS.ReadableStream; name: string; sizeBytes: number }> {
  const filePath = Buffer.from(key, "base64url").toString();
  const name = backupRelativeName(filePath);
  const file = getBucket().file(filePath);
  const [exists] = await file.exists();
  if (!exists) throw new Error("Backup not found");
  const [meta] = await file.getMetadata();
  return {
    stream: file.createReadStream(),
    name,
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
    archive.append(file.createReadStream(), { name: `${backup.scope}/${backup.name}` });
  }
}

export async function streamSingleBackupAsZip(
  key: string,
  archive: import("archiver").Archiver
): Promise<string> {
  const filePath = Buffer.from(key, "base64url").toString();
  const name = backupRelativeName(filePath);
  const file = getBucket().file(filePath);
  const [exists] = await file.exists();
  if (!exists) throw new Error("Backup not found");
  archive.append(file.createReadStream(), { name });
  return name.replace(/\.sql\.gz$/, ".zip");
}

async function runPsqlRestore(sqlFile: string): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL is not set");
  const { spawn } = await import("child_process");
  await new Promise<void>((resolve, reject) => {
    // --file is required for --single-transaction. Ignore user psql configuration
    // and stop on the first SQL error so the entire restore rolls back.
    const psql = spawn("psql", [
      "--dbname", databaseUrl, "--no-psqlrc", "--no-password",
      "--set", "ON_ERROR_STOP=on", "--single-transaction", "--file", sqlFile,
    ], { stdio: ["ignore", "ignore", "pipe"] });
    // Drain stderr without logging SQL, resident data, or connection credentials.
    psql.stderr.resume();
    psql.on("error", () => reject(new Error("Could not start the database restore process.")));
    psql.on("close", (code) => {
      if (code !== 0) reject(new Error(
        `Restore failed (psql exit ${code ?? "signal"}). SQL conflicts or a database error prevented completion. Restore into an empty database; existing tables are not automatically replaced.`,
      ));
      else resolve();
    });
  });
}

let restoreInProgress = false;

export async function restoreFromSqlGz(buffer: Buffer): Promise<void> {
  if (restoreInProgress) throw new Error("A database restore is already in progress.");
  restoreInProgress = true;
  const { createGunzip } = await import("zlib");
  const { Readable } = await import("stream");
  const { pipeline } = await import("stream/promises");
  const { mkdtemp, rm } = await import("fs/promises");
  const { createWriteStream } = await import("fs");
  const { tmpdir } = await import("os");
  const { join } = await import("path");
  let directory: string | undefined;
  try {
    directory = await mkdtemp(join(tmpdir(), "portal-restore-"));
    const sqlFile = join(directory, "backup.sql");
    // Fully validate gzip (including its checksum) BEFORE executing any SQL.
    // A truncated input stream must never commit an incomplete restore.
    try {
      await pipeline(Readable.from(buffer), createGunzip(), createWriteStream(sqlFile, { mode: 0o600 }));
    } catch {
      throw new Error("The backup could not be decompressed. It may be damaged or incomplete; no restore was started.");
    }
    await runPsqlRestore(sqlFile);
  } finally {
    try {
      if (directory) await rm(directory, { recursive: true, force: true });
    } finally {
      restoreInProgress = false;
    }
  }
}

export async function restoreFromZip(buffer: Buffer): Promise<void> {
  const AdmZip = (await import("adm-zip")).default;
  const zip = new AdmZip(buffer);
  const entries = zip.getEntries().filter((e) => e.entryName.endsWith(".sql.gz"));
  if (entries.length === 0) throw new Error("No .sql.gz file found inside the zip archive");
  if (entries.length !== 1) throw new Error("Choose a single-backup ZIP, not Download All. The archive contains multiple backups.");
  const sqlGzBuffer = entries[0].getData();
  await restoreFromSqlGz(sqlGzBuffer);
}

let schedulerStarted = false;

export function startBackupScheduler(): void {
  if (schedulerStarted) return;
  schedulerStarted = true;

  const run = () =>
    runBackgroundOperation("scheduled database backup", createBackup).catch((err) =>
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
