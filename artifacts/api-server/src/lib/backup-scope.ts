export type BackupEnvironment = "development" | "production";
export const ORIGINAL_BACKUP_PREFIX = "backups/";
export const LEGACY_BACKUP_PREFIX = "backup-history/legacy/";

export function backupEnvironment(env = process.env): BackupEnvironment {
  // NODE_ENV is also production for local builds; it is not a deployment marker.
  return env.REPLIT_DEPLOYMENT === "1" ? "production" : "development";
}

export function backupPrefix(environment = backupEnvironment()): string {
  // Outside backups/ so older deployed code cannot prune new backups.
  return `backup-history/${environment}/`;
}

export function backupRelativeName(path: string, environment = backupEnvironment()): string {
  const prefix = [backupPrefix(environment), LEGACY_BACKUP_PREFIX].find(p => path.startsWith(p));
  if (!prefix) throw new Error("Invalid backup key");
  const name = path.slice(prefix.length);
  if (!/^(?:recovery\/)?[^/\\:\0]+\.sql\.gz$/.test(name) || name.includes("..")) {
    throw new Error("Invalid backup key");
  }
  return name;
}

export function isRetainedBackup(path: string, environment = backupEnvironment()): boolean {
  const prefix = backupPrefix(environment);
  return path.startsWith(prefix) && /^backup-[^/]+\.sql\.gz$/.test(path.slice(prefix.length));
}