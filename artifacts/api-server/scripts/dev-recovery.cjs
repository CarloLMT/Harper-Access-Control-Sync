// Standalone recovery tool: imports no application modules or UniFi clients.
// Default is read-only. There is deliberately NO wipe command.
const { spawnSync, spawn } = require("node:child_process");
const { createReadStream, createWriteStream } = require("node:fs");
const { mkdtemp, rm } = require("node:fs/promises");
const { pipeline } = require("node:stream/promises");
const { createGunzip } = require("node:zlib");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
class RecoveryError extends Error {}

// Matched against Replit's explicitly targeted DEVELOPMENT database.
// These are database identity markers, not credentials.
const EXPECTED = {
  system: "7637277438588342294",
  database: "heliumdb",
  oid: "16384",
};
function sql(query) {
  const result = spawnSync("psql", [
    "--dbname", process.env.DATABASE_URL, "-X", "--no-password", "-At", "-v", "ON_ERROR_STOP=1", "-c", query,
  ], { env: process.env,
    encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });
  if (result.status !== 0) throw new RecoveryError("Database check failed; connection details withheld.");
  return result.stdout.trim();
}
function verifyTarget() {
  if (!process.env.DATABASE_URL) throw new RecoveryError("DATABASE_URL is required.");
  if (process.env.REPLIT_DEPLOYMENT === "1" || process.env.NODE_ENV === "production") {
    throw new RecoveryError("Recovery is prohibited in a production runtime.");
  }
  const identity = JSON.parse(sql(`SELECT json_build_object(
    'system', (SELECT system_identifier::text FROM pg_control_system()),
    'database', current_database(),
    'oid', (SELECT oid::text FROM pg_database WHERE datname=current_database()))`));
  if (Object.keys(EXPECTED).some(key => identity[key] !== EXPECTED[key])) {
    throw new RecoveryError("Database identity does not match the verified development target. STOP.");
  }
}
const schemaFilter = "n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_toast%' AND n.nspname NOT LIKE 'pg_temp%'";
function inventory() {
  return JSON.parse(sql(`SELECT json_build_object(
    'schemas', (SELECT coalesce(json_agg(nspname ORDER BY nspname), '[]') FROM pg_namespace n WHERE ${schemaFilter}),
    'relations', (SELECT coalesce(json_agg(x ORDER BY x.schema,x.name), '[]') FROM
      (SELECT n.nspname AS schema,c.relname AS name,c.relkind AS kind
       FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE ${schemaFilter}) x),
    'types', (SELECT coalesce(json_agg(x ORDER BY x.schema,x.name), '[]') FROM
      (SELECT n.nspname AS schema,t.typname AS name,t.typtype AS kind
       FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace
       WHERE ${schemaFilter} AND t.typtype IN ('e','d')) x),
    'routines', (SELECT coalesce(json_agg(n.nspname || '.' || p.proname), '[]')
      FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE ${schemaFilter}),
    'extensions', (SELECT coalesce(json_agg(extname), '[]') FROM pg_extension),
    'large_objects', (SELECT count(*) FROM pg_largeobject_metadata))`));
}
async function main() {
  const [command = "inspect", file, confirmation] = process.argv.slice(2);
  if (!["inspect", "restore"].includes(command)) throw new RecoveryError("Use inspect or restore <trusted.sql.gz> --dev-stopped-and-restore-approved");
  verifyTarget();
  const objects = inventory();
  if (command === "inspect") {
    console.log("PASS: connection matches independently verified development database.");
    console.log(JSON.stringify(objects, null, 2));
    console.log("Read-only inspection complete. No objects or data changed.");
    return;
  }
  if (!file?.endsWith(".sql.gz") || confirmation !== "--dev-stopped-and-restore-approved") {
    throw new RecoveryError("Restore requires a trusted .sql.gz file and --dev-stopped-and-restore-approved. This tool never clears existing objects.");
  }
  if (objects.relations.length || objects.types.length || objects.routines.length ||
      objects.large_objects !== 0 || objects.schemas.some(s => s !== "public") ||
      objects.extensions.some(e => e !== "plpgsql")) {
    throw new RecoveryError("Target is not empty. Refusing restore. Clearing requires a separately approved procedure.");
  }
  if (Number(sql("SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() AND backend_type='client backend'")) !== 0) {
    throw new RecoveryError("Other database clients are connected. Stop dev activity before recovery.");
  }
  const directory = await mkdtemp(join(tmpdir(), "dev-recovery-"));
  try {
    const path = join(directory, "restore.sql");
    await pipeline(createReadStream(file), createGunzip(), createWriteStream(path, { mode: 0o600 }));
    verifyTarget();
    await new Promise((resolve, reject) => {
      const child = spawn("psql", ["--dbname", process.env.DATABASE_URL, "-X", "--no-password", "-v", "ON_ERROR_STOP=on",
        "--single-transaction", "--file", path],
      { env: process.env, stdio: ["ignore", "ignore", "pipe"] });
      child.stderr.resume();
      child.on("error", () => reject(new RecoveryError("Restore process could not start.")));
      child.on("close", code => code === 0 ? resolve() : reject(new RecoveryError("Restore failed. Keep development stopped and investigate.")));
    });
    console.log("Restore SQL completed. Verify data against the backup before starting development.");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
main().catch(error => {
  // Never emit subprocess output, URLs, SQL contents, or file contents on error.
  console.error(error instanceof RecoveryError ? error.message : "Recovery refused or failed. Check the command, empty-target requirement, connected clients, and trusted backup. Keep dev stopped if a restore was attempted.");
  process.exitCode = 1;
});