/**
 * Destructive development-database replacement.
 *
 * This module deliberately has no route, job, or UniFi imports.  Callers must
 * additionally hold the application's maintenance gate for the whole call.
 */
import { createHash, randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { spawn } from "node:child_process";
import { gunzipSync } from "node:zlib";
import { pool, DatabaseClient } from "@workspace/db";
import { createBackup } from "./backup";

const EXPECTED_IDENTITY = {
  system: "7637277438588342294",
  database: "heliumdb",
  oid: "16384",
} as const;
const LOCK_KEY = "7265736973796e63"; // fixed, namespaced 64-bit advisory lock
const MAX_UPLOAD_BYTES = 512 * 1024 * 1024;
const MAX_SQL_BYTES = 1024 * 1024 * 1024;

const REQUIRED_COLUMNS: Record<string, string[]> = {
  users: ["id", "username", "password_hash", "role", "display_name", "is_active", "last_login_at", "created_at", "updated_at"],
  residents: ["id", "first_name", "last_name", "unit_number", "address", "email", "phone", "role", "notes", "sec_first_name", "sec_last_name", "sec_address", "sec_email", "sec_phone", "source", "unifi_user_id", "sync_status", "sync_error", "synced_at", "resident_type", "self_registered", "has_pending_changes", "lease_expires_at", "archived_at", "merged_into", "created_at", "updated_at"],
  vehicles: ["id", "resident_id", "license_plate", "state", "make", "model", "color", "year", "rfid_tag", "toll_tag_number", "nfc_card", "is_primary", "created_at"],
  credentials: ["id", "resident_id", "type", "label", "pin_value", "nfc_token", "unifi_credential_id", "created_at"],
};

type Queryable = {
  query(query: string, values?: unknown[]): Promise<{ rows: any[] }>;
};
type Snapshot = {
  tables: Array<{ schema: string; table: string; count: number; sha256: string }>;
  sequences: Array<{ schema: string; sequence: string; last_value: string; is_called: boolean }>;
};
type Inventory = {
  schemas: string[];
  relations: Array<{ schema: string; name: string; kind: string }>;
  enums: Array<{ schema: string; name: string }>;
  otherTypes: number;
  routines: number;
  extensions: string[];
  largeObjects: number;
};

export class SafeReplacementError extends Error {}
function safeError(message: string): Error {
  return new SafeReplacementError(message);
}

function quoteIdentifier(value: string): string {
  if (!/^[a-z_][a-z0-9_]*$/.test(value)) throw safeError("Backup contains an unsafe database identifier.");
  return `"${value.replaceAll('"', '""')}"`;
}

function qualified(schema: string, name: string): string {
  return `${quoteIdentifier(schema)}.${quoteIdentifier(name)}`;
}

function literal(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function runtimeAllowsReplacement(): boolean {
  return process.env.NODE_ENV === "development" &&
    process.env.REPLIT_DEPLOYMENT !== "1" &&
    typeof process.env.DATABASE_URL === "string" &&
    process.env.DATABASE_URL.length > 0;
}

/**
 * This is intentionally only an environment-level UI/route capability check.
 * replaceDevelopmentFromBackup independently checks the live SQL identity.
 */
export function canReplaceDevelopmentDatabase(): boolean {
  return runtimeAllowsReplacement();
}

async function assertDevelopmentIdentity(client: Queryable): Promise<void> {
  if (!runtimeAllowsReplacement()) {
    throw safeError("Database replacement is prohibited outside the development runtime.");
  }
  const result = await client.query(`SELECT
    (SELECT system_identifier::text FROM pg_control_system()) AS system,
    current_database() AS database,
    (SELECT oid::text FROM pg_database WHERE datname=current_database()) AS oid`);
  const identity = result.rows[0];
  if (!identity ||
      identity.system !== EXPECTED_IDENTITY.system ||
      identity.database !== EXPECTED_IDENTITY.database ||
      identity.oid !== EXPECTED_IDENTITY.oid) {
    throw safeError("Database identity does not match the pinned development database.");
  }
}

async function run(command: string, args: string[], options: {
  stdoutFile?: string;
} = {}): Promise<{ stderr: string }> {
  return await new Promise((resolve, reject) => {
    const output = options.stdoutFile
      ? createWriteStream(options.stdoutFile, { mode: 0o600 })
      : undefined;
    const child = spawn(command, args, {
      stdio: ["ignore", output ? "pipe" : "ignore", "pipe"],
      env: process.env,
    });
    const stderr: Buffer[] = [];
    child.stderr!.on("data", (chunk: Buffer) => {
      // Retain only enough to classify a missing-role error; never return it.
      if (stderr.reduce((n, part) => n + part.length, 0) < 256 * 1024) stderr.push(chunk);
    });
    if (output) child.stdout!.pipe(output);
    let settled = false;
    let childCode: number | null | undefined;
    let outputFinished = !output;
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      output?.destroy();
      reject(error);
    };
    const finish = () => {
      if (settled || childCode === undefined || !outputFinished) return;
      settled = true;
      const text = Buffer.concat(stderr).toString("utf8");
      if (childCode !== 0) {
        if (/role\s+"[^"]+"\s+does not exist/i.test(text)) {
          reject(safeError("Backup restore requires a database role that is absent from this development cluster."));
        } else {
          reject(safeError(`${command} failed; database output was withheld.`));
        }
      } else {
        resolve({ stderr: text });
      }
    };
    child.on("error", () => fail(safeError(`Could not start ${command}.`)));
    output?.on("error", () => {
      child.kill();
      fail(safeError("Could not write a private restore file."));
    });
    output?.on("finish", () => {
      outputFinished = true;
      finish();
    });
    child.on("close", (code) => {
      childCode = code;
      finish();
    });
  });
}

async function extractSql(buffer: Buffer, filename: string): Promise<Buffer> {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0 || buffer.length > MAX_UPLOAD_BYTES) {
    throw safeError("Backup upload is empty or exceeds the safe size limit.");
  }
  const lower = filename.toLowerCase();
  let gzip: Buffer;
  if (lower.endsWith(".sql.gz")) {
    gzip = buffer;
  } else if (lower.endsWith(".zip")) {
    let archive;
    try {
      const AdmZip = (await import("adm-zip")).default;
      archive = new AdmZip(buffer);
    } catch {
      throw safeError("The uploaded ZIP is damaged or invalid.");
    }
    const entries = archive.getEntries().filter((entry) => !entry.isDirectory);
    const entryName = entries.length === 1 ? entries[0].entryName : "";
    const entryBase = posix.basename(entryName);
    // Single recovery downloads retain their recovery/ storage prefix. Read the
    // bytes directly, never extract paths to disk or allow arbitrary nesting.
    const supportedPath = entryName === entryBase || entryName === `recovery/${entryBase}`;
    if (entries.length !== 1 ||
        !entries[0].entryName.toLowerCase().endsWith(".sql.gz") ||
        !supportedPath || /[\\:\0]/.test(entryName)) {
      throw safeError("ZIP must contain exactly one .sql.gz backup at the top level or inside recovery/, and no other files.");
    }
    try {
      gzip = entries[0].getData();
    } catch {
      throw safeError("The .sql.gz entry is damaged or incomplete.");
    }
  } else {
    throw safeError("Choose a .sql.gz backup or a ZIP containing exactly one .sql.gz backup.");
  }
  let sql: Buffer;
  try {
    sql = gunzipSync(gzip, { maxOutputLength: MAX_SQL_BYTES });
  } catch {
    throw safeError("The compressed SQL backup is damaged, incomplete, or too large.");
  }
  const text = sql.toString("utf8");
  if (sql.length === 0 ||
      !Buffer.from(text, "utf8").equals(sql) ||
      !text.includes("PostgreSQL database dump") ||
      // A plain pg_dump may use COPY terminators and PG17 restrict guards,
      // but it never needs client-side shell/include/connect commands.
      text.split(/\r?\n/).some((line) =>
        line.startsWith("\\") &&
        line !== "\\." &&
        !/^\\(?:un)?restrict [A-Za-z0-9]+$/.test(line)
      ) ||
      // These constructs are never needed by the accepted app-only
      // inventory and must not execute even in the disposable database.
      /\b(?:CREATE\s+(?:OR\s+REPLACE\s+)?(?:FUNCTION|PROCEDURE)|CREATE\s+EXTENSION|ALTER\s+SYSTEM|CREATE\s+DATABASE|DROP\s+DATABASE)\b/i.test(text) ||
      /\bCOPY[^\r\n;]*\b(?:FROM|TO)\s+PROGRAM\b/i.test(text)) {
    throw safeError("The upload is not a trusted plain pg_dump of the supported application database.");
  }
  return sql;
}

/**
 * Removes only role-dependent statements emitted by a plain pg_dump. Parsing
 * is line-oriented because pg_dump emits these statements on one complete
 * line. Anything role-related outside that narrow form is rejected rather
 * than rewritten. COPY payload bytes are never interpreted as SQL.
 */
function normalizePgDumpOwnership(sql: Buffer): Buffer {
  const identifier = String.raw`(?:"(?:[^"]|"")*"|[A-Za-z_][A-Za-z0-9_$]*)`;
  const qualified = `${identifier}(?:\\.${identifier})?`;
  const role = String.raw`(?:"(?:[^"]|"")*"|[A-Za-z_][A-Za-z0-9_$]*|CURRENT_USER|SESSION_USER)`;
  const ownerStatement = new RegExp(
    `^ALTER (?:TABLE|SEQUENCE|TYPE|SCHEMA)(?: ONLY)? ${qualified} OWNER TO ${role};$`,
    "i",
  );
  const aclStatement = /^(?:GRANT|REVOKE) [^;\r\n]+;$/i;
  // Default ACLs refer to source roles just like object ACLs. Accept only a
  // complete pg_dump statement; never carry source role defaults to the target.
  const defaultAclStatement = new RegExp(
    `^ALTER DEFAULT PRIVILEGES FOR ROLE ${role} IN SCHEMA ${identifier} ` +
    `(?:GRANT (?:ALL(?: PRIVILEGES)?|[A-Z]+(?:, [A-Z]+)*) ON (?:TABLES|SEQUENCES|FUNCTIONS|ROUTINES|TYPES|SCHEMAS) TO ${role}(?: WITH GRANT OPTION)?|` +
    `REVOKE (?:ALL(?: PRIVILEGES)?|[A-Z]+(?:, [A-Z]+)*) ON (?:TABLES|SEQUENCES|FUNCTIONS|ROUTINES|TYPES|SCHEMAS) FROM ${role});$`,
    "i",
  );
  const lines = sql.toString("utf8").match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const output: string[] = [];
  let inCopy = false;

  for (const line of lines) {
    const statement = line.endsWith("\n")
      ? line.slice(0, line.endsWith("\r\n") ? -2 : -1)
      : line;
    if (inCopy) {
      output.push(line);
      if (statement === "\\.") inCopy = false;
      continue;
    }
    if (/^COPY .+ FROM stdin;$/i.test(statement)) {
      inCopy = true;
      output.push(line);
      continue;
    }
    if (ownerStatement.test(statement) || aclStatement.test(statement) || defaultAclStatement.test(statement)) {
      // This intentionally includes public-schema ownership/ACL statements:
      // omitting them preserves the destination public schema's current owner
      // and grants instead of importing production role names.
      continue;
    }
    if (/^(?:GRANT|REVOKE)\b/i.test(statement) ||
        /^ALTER\b.*\bOWNER\s+TO\b/i.test(statement) ||
        /^ALTER DEFAULT PRIVILEGES\b/i.test(statement) ||
        /^SET SESSION AUTHORIZATION\b/i.test(statement)) {
      throw safeError("Backup uses unsupported multiline or role-dependent pg_dump syntax.");
    }
    output.push(line);
  }
  if (inCopy) throw safeError("Backup contains an incomplete COPY data section.");
  return Buffer.from(output.join(""), "utf8");
}

/**
 * Filter PostgreSQL's archive catalog, not SQL text: SQL-looking values in COPY
 * data, defaults, or comments must never be interpreted or rewritten here.
 * The destination public schema already exists and must retain its metadata.
 */
function preservePublicSchemaRestoreList(list: string): string {
  return list.split("\n").filter((line) => {
    if (!line.trim() || line.startsWith(";")) return true;
    const entry = /^\d+;\s+\d+\s+\d+\s+(.+)$/.exec(line);
    if (!entry) throw safeError("Unrecognized normalized backup catalog entry.");
    const description = entry[1];
    if (/^(?:SCHEMA - public|(?:COMMENT|ACL|SECURITY LABEL) - SCHEMA public)(?:\s|$)/.test(description)) {
      return false;
    }
    if (/^(?:SCHEMA |(?:COMMENT|ACL|SECURITY LABEL) - SCHEMA )/.test(description)) {
      throw safeError("Normalized backup contains unsupported schema metadata.");
    }
    return true;
  }).join("\n");
}

async function normalizeRehearsedBackup(databaseUrl: string, directory: string): Promise<string> {
  const archiveFile = join(directory, "rehearsed.dump");
  const catalogFile = join(directory, "rehearsed.list");
  const filteredFile = join(directory, "restore.list");
  const normalizedFile = join(directory, "normalized.sql");
  await run("pg_dump", [
    "--no-password", "--format=custom", "--schema=public", "--dbname", databaseUrl,
  ], { stdoutFile: archiveFile });
  await run("pg_restore", ["--list", archiveFile], { stdoutFile: catalogFile });
  await writeFile(filteredFile, preservePublicSchemaRestoreList(await readFile(catalogFile, "utf8")), { mode: 0o600 });
  await run("pg_restore", [
    "--no-owner", "--no-acl", "--use-list", filteredFile, "--file=-", archiveFile,
  ], { stdoutFile: normalizedFile });
  const normalized = await readFile(normalizedFile, "utf8");
  if (!normalized.trim()) throw safeError("Normalized backup was empty.");
  return normalized;
}

const SCHEMA_FILTER = `n.nspname NOT IN ('pg_catalog','information_schema')
  AND n.nspname NOT LIKE 'pg_toast%' AND n.nspname NOT LIKE 'pg_temp%'`;

async function inventory(client: Queryable): Promise<Inventory> {
  const { rows } = await client.query(`SELECT json_build_object(
    'schemas', (SELECT coalesce(json_agg(nspname ORDER BY nspname),'[]') FROM pg_namespace n WHERE ${SCHEMA_FILTER}),
    'relations', (SELECT coalesce(json_agg(x ORDER BY x.schema,x.name),'[]') FROM
      (SELECT n.nspname AS schema,c.relname AS name,c.relkind AS kind
       FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE ${SCHEMA_FILTER}) x),
    'enums', (SELECT coalesce(json_agg(x ORDER BY x.schema,x.name),'[]') FROM
      (SELECT n.nspname AS schema,t.typname AS name FROM pg_type t
       JOIN pg_namespace n ON n.oid=t.typnamespace WHERE ${SCHEMA_FILTER} AND t.typtype='e') x),
    'otherTypes', (SELECT count(*)::int FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace
       WHERE ${SCHEMA_FILTER} AND (t.typtype IN ('d','r','m') OR
         (t.typtype='c' AND EXISTS (SELECT 1 FROM pg_class c WHERE c.oid=t.typrelid AND c.relkind='c')))),
    'routines', (SELECT count(*)::int FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE ${SCHEMA_FILTER}),
    'extensions', (SELECT coalesce(json_agg(extname ORDER BY extname),'[]') FROM pg_extension),
    'largeObjects', (SELECT count(*)::int FROM pg_largeobject_metadata)
  ) AS value`);
  return rows[0].value as Inventory;
}

function validateTableColumns(table: string, columns: string[]): void {
  const expected = REQUIRED_COLUMNS[table];
  if (!expected) throw safeError("Unknown application table compatibility check.");
  const missing = expected.filter((column) => !columns.includes(column));
  const unexpected = columns.filter((column) => !expected.includes(column));
  // ALTER TABLE appends new columns. Physical order differs across otherwise
  // identical schema histories; COPY in pg_dump names its columns explicitly.
  if (missing.length || unexpected.length || columns.length !== expected.length) {
    const details = [
      missing.length ? `missing columns: ${missing.join(", ")}` : "",
      unexpected.length ? `unexpected columns: ${unexpected.map((name) => /^[a-z_][a-z0-9_]*$/.test(name) ? name : "(unsupported name)").join(", ")}` : "",
    ].filter(Boolean).join("; ");
    throw safeError(`Backup has an incompatible ${table} table structure${details ? ` (${details})` : ""}.`);
  }
}

async function validateAppDatabase(
  client: Queryable,
  requireUsableStaff = true,
  allowSourceSystem = false,
): Promise<Inventory> {
  const found = await inventory(client);
  // Only the first disposable upload rehearsal may contain platform migration
  // metadata. The normalized dump selects public only; target validation and
  // replacement remain strictly app-only.
  const allowedSchema = (schema: string) => schema === "public" || (allowSourceSystem && schema === "_system");
  if (!found.schemas.includes("public") || found.schemas.some((schema) => !allowedSchema(schema)) ||
      found.relations.some((item) => !allowedSchema(item.schema) || !["r", "i", "S"].includes(item.kind)) ||
      found.enums.some((item) => item.schema !== "public") ||
      found.otherTypes !== 0 || found.routines !== 0 || found.largeObjects !== 0 ||
      JSON.stringify(found.extensions) !== JSON.stringify(["plpgsql"])) {
    throw safeError("Backup contains unsupported schemas or database objects.");
  }
  const tables = new Set(found.relations.filter((item) => item.kind === "r").map((item) => item.name));
  for (const table of Object.keys(REQUIRED_COLUMNS)) {
    if (!tables.has(table)) throw safeError(`Backup is missing the required ${table} table.`);
    const { rows } = await client.query(
      `SELECT column_name FROM information_schema.columns
       WHERE table_schema='public' AND table_name=$1 ORDER BY ordinal_position`,
      [table],
    );
    const columns = rows.map((row) => String(row.column_name));
    validateTableColumns(table, columns);
  }
  if (requireUsableStaff) {
    const { rows } = await client.query(`SELECT EXISTS (
      SELECT 1 FROM public.users
      WHERE role::text='staff' AND is_active IS TRUE AND length(password_hash) > 0
    ) AS usable`);
    if (!rows[0]?.usable) {
      throw safeError("Backup has no active staff account with a password hash; replacement would cause lockout.");
    }
  }
  return found;
}

async function snapshot(client: Queryable): Promise<Snapshot> {
  const result: Snapshot = { tables: [], sequences: [] };
  const { rows: tables } = await client.query(
    "SELECT schemaname,tablename FROM pg_tables WHERE schemaname='public' ORDER BY schemaname,tablename",
  );
  for (const { schemaname, tablename } of tables) {
    const name = qualified(String(schemaname), String(tablename));
    const { rows } = await client.query(`SELECT count(*)::int AS count,
      encode(sha256(convert_to(coalesce(string_agg(octet_length(row)::text || ':' || row,
        '' ORDER BY row COLLATE "C"), ''), 'UTF8')), 'hex') AS sha256
      FROM (SELECT to_jsonb(t)::text AS row FROM ${name} t) values_to_hash`);
    result.tables.push({
      schema: String(schemaname),
      table: String(tablename),
      count: Number(rows[0].count),
      sha256: String(rows[0].sha256),
    });
  }
  const { rows: sequences } = await client.query(
    "SELECT schemaname,sequencename FROM pg_sequences WHERE schemaname='public' ORDER BY schemaname,sequencename",
  );
  for (const { schemaname, sequencename } of sequences) {
    const { rows } = await client.query(
      `SELECT last_value::text,is_called FROM ${qualified(String(schemaname), String(sequencename))}`,
    );
    result.sequences.push({
      schema: String(schemaname),
      sequence: String(sequencename),
      last_value: String(rows[0].last_value),
      is_called: Boolean(rows[0].is_called),
    });
  }
  return result;
}

function verificationSql(state: Snapshot): string {
  return state.tables.map((table) => `DO $verify$ BEGIN
    IF (SELECT count(*) FROM ${qualified(table.schema, table.table)}) <> ${table.count}
      OR (SELECT encode(sha256(convert_to(coalesce(string_agg(octet_length(row)::text || ':' || row,
          '' ORDER BY row COLLATE "C"), ''), 'UTF8')), 'hex')
          FROM (SELECT to_jsonb(t)::text AS row FROM ${qualified(table.schema, table.table)} t) values_to_hash)
        <> ${literal(table.sha256)}
    THEN RAISE EXCEPTION 'Restored table verification failed'; END IF;
  END $verify$;`).concat(state.sequences.map((sequence) => `DO $verify$ BEGIN
    IF (SELECT last_value::text <> ${literal(sequence.last_value)}
      OR is_called <> ${sequence.is_called ? "true" : "false"}
      FROM ${qualified(sequence.schema, sequence.sequence)})
    THEN RAISE EXCEPTION 'Restored sequence verification failed'; END IF;
  END $verify$;`)).join("\n");
}

function identityGuardSql(): string {
  return `DO $target$ BEGIN
    IF current_database() <> '${EXPECTED_IDENTITY.database}'
      OR (SELECT oid::text FROM pg_database WHERE datname=current_database()) <> '${EXPECTED_IDENTITY.oid}'
      OR (SELECT system_identifier::text FROM pg_control_system()) <> '${EXPECTED_IDENTITY.system}'
    THEN RAISE EXCEPTION 'Pinned development identity guard failed'; END IF;
  END $target$;`;
}

function buildReplacementTransaction(options: {
  liveInventory: Inventory;
  liveState: Snapshot;
  restoredState: Snapshot;
  normalizedSql: string;
  identityGuard?: string;
}): string {
  const liveTables = options.liveInventory.relations.filter((item) => item.kind === "r");
  const liveSequences = options.liveInventory.relations.filter((item) => item.kind === "S");
  const liveEnums = options.liveInventory.enums;
  if (liveTables.length === 0) throw safeError("Live target has no permitted application tables.");
  const drops = [
    `DROP TABLE ${liveTables.map((item) => qualified(item.schema, item.name)).join(", ")} RESTRICT;`,
    ...liveSequences.map((item) => `DROP SEQUENCE IF EXISTS ${qualified(item.schema, item.name)} RESTRICT;`),
    ...(liveEnums.length
      ? [`DROP TYPE ${liveEnums.map((item) => qualified(item.schema, item.name)).join(", ")} RESTRICT;`]
      : []),
  ];
  const guard = options.identityGuard ?? identityGuardSql();
  return [
    "SET lock_timeout='10s';",
    guard,
    `LOCK TABLE ${liveTables.map((item) => qualified(item.schema, item.name)).join(", ")} IN ACCESS EXCLUSIVE MODE;`,
    verificationSql(options.liveState),
    ...drops,
    options.normalizedSql,
    verificationSql(options.restoredState),
    guard,
  ].join("\n");
}

function sameSnapshot(left: Snapshot, right: Snapshot): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function createScratchClient(connectionString: string) {
  return new DatabaseClient({ connectionString });
}

/**
 * Fully rehearses an uploaded backup in a disposable UUID database, makes a
 * durable backup of current development, then atomically replaces permitted
 * public application objects.
 */
export async function replaceDevelopmentFromBackup(
  buffer: Buffer,
  filename: string,
  onProgress: (stage: string) => void,
): Promise<{ safetyBackupName: string; tableCount: number; residentCount: number }> {
  if (!runtimeAllowsReplacement()) {
    throw safeError("Database replacement is prohibited outside the development runtime.");
  }
  process.umask(0o077);
  onProgress("Validating uploaded backup");
  const uploadedSql = await extractSql(buffer, filename);
  onProgress("Normalizing backup ownership and grants");
  const rehearsableSql = normalizePgDumpOwnership(uploadedSql);
  const databaseUrl = process.env.DATABASE_URL!;
  // The shared DB package owns this dependency. Never resolve it from cwd:
  // managed API workflows start inside the artifact, not the workspace root.
  onProgress("Connecting to development database");
  const lockClient = await pool.connect();
  const directory = await mkdtemp(join(tmpdir(), "resident-dev-replacement-"));
  await chmod(directory, 0o700);
  const scratchName = `replacement_${randomUUID().replaceAll("-", "")}`;
  const scratchUrl = new URL(databaseUrl);
  scratchUrl.pathname = `/${scratchName}`;
  const rawFile = join(directory, "uploaded.sql");
  const normalizedFile = join(directory, "normalized.sql");
  const transactionFile = join(directory, "replacement.sql");
  let scratchCreated = false;
  let safetyBackupName = "";
  let scratchClient: any;
  try {
    await assertDevelopmentIdentity(lockClient);
    const { rows: lockRows } = await lockClient.query(
      `SELECT pg_try_advisory_lock(('x' || $1)::bit(64)::bigint) AS locked`,
      [LOCK_KEY],
    );
    if (!lockRows[0]?.locked) throw safeError("Another development database replacement is already running.");

    await writeFile(rawFile, rehearsableSql, { mode: 0o600, flag: "wx" });
    onProgress("Rehearsing backup in disposable database");
    await lockClient.query(`CREATE DATABASE ${quoteIdentifier(scratchName)} TEMPLATE template0`);
    scratchCreated = true;
    await run("psql", [
      "--dbname", scratchUrl.toString(), "--no-psqlrc", "--no-password",
      "--set", "ON_ERROR_STOP=on", "--single-transaction", "--file", rawFile,
    ]);
    scratchClient = createScratchClient(scratchUrl.toString());
    await scratchClient.connect();
    const { rows: scratchIdentity } = await scratchClient.query("SELECT current_database() AS name");
    if (scratchIdentity[0]?.name !== scratchName) throw safeError("Disposable database identity check failed.");
    await validateAppDatabase(scratchClient, true, true);
    const expected = await snapshot(scratchClient);
    const resident = expected.tables.find((table) => table.table === "residents");
    if (!resident) throw safeError("Backup is missing the residents table.");

    onProgress("Normalizing rehearsed backup");
    const normalized = await normalizeRehearsedBackup(scratchUrl.toString(), directory);

    // Rehearse the normalized, ownership-neutral dump too, not only the upload.
    const normalizedName = `replacement_${randomUUID().replaceAll("-", "")}`;
    const normalizedUrl = new URL(databaseUrl);
    normalizedUrl.pathname = `/${normalizedName}`;
    await scratchClient.end();
    scratchClient = undefined;
    await lockClient.query(`DROP DATABASE ${quoteIdentifier(scratchName)} WITH (FORCE)`);
    scratchCreated = false;
    await lockClient.query(`CREATE DATABASE ${quoteIdentifier(normalizedName)} TEMPLATE template0`);
    scratchCreated = true;
    // From here scratchName is not used for cleanup; retain the generated name locally.
    (scratchUrl as URL).pathname = `/${normalizedName}`;
    await run("psql", [
      "--dbname", normalizedUrl.toString(), "--no-psqlrc", "--no-password",
      "--set", "ON_ERROR_STOP=on", "--single-transaction", "--file", normalizedFile,
    ]);
    scratchClient = createScratchClient(normalizedUrl.toString());
    await scratchClient.connect();
    await validateAppDatabase(scratchClient);
    if (!sameSnapshot(expected, await snapshot(scratchClient))) {
      throw safeError("Ownership-neutral backup rehearsal did not preserve all data and sequences.");
    }
    await scratchClient.end();
    scratchClient = undefined;
    await lockClient.query(`DROP DATABASE ${quoteIdentifier(normalizedName)} WITH (FORCE)`);
    scratchCreated = false;

    onProgress("Checking live development database");
    await assertDevelopmentIdentity(lockClient);
    const liveInventory = await validateAppDatabase(lockClient, false);
    const liveTables = liveInventory.relations.filter((item) => item.kind === "r");
    if (liveTables.length === 0) throw safeError("Live development has no permitted application tables.");
    // This exact state is checked again inside the replacement transaction.
    // It also makes direct/non-application writes during the safety backup fail
    // closed rather than allowing an un-backed-up last-second change.
    const liveBeforeSafetyBackup = await snapshot(lockClient);

    onProgress("Creating durable safety backup");
    const safety = await createBackup({ purpose: "recovery" });
    if (!safety.name || safety.sizeBytes <= 0) throw safeError("Safety backup upload did not complete.");
    safetyBackupName = safety.name;
    onProgress(`Safety backup saved: ${safetyBackupName}`);

    await assertDevelopmentIdentity(lockClient);
    // Detect schema changes while pg_dump/upload was running, before any write.
    const checkedAgain = await validateAppDatabase(lockClient, false);
    if (JSON.stringify(checkedAgain) !== JSON.stringify(liveInventory)) {
      throw safeError("Live development schema changed during safety backup; replacement was cancelled.");
    }
    const transaction = buildReplacementTransaction({
      liveInventory,
      liveState: liveBeforeSafetyBackup,
      restoredState: expected,
      normalizedSql: normalized,
    });
    await writeFile(transactionFile, transaction, { mode: 0o600, flag: "wx" });

    onProgress("Atomically replacing development database");
    await run("psql", [
      "--dbname", databaseUrl, "--no-psqlrc", "--no-password",
      "--set", "ON_ERROR_STOP=on", "--single-transaction", "--file", transactionFile,
    ]);
    onProgress("Verifying replacement");
    await assertDevelopmentIdentity(lockClient);
    await validateAppDatabase(lockClient);
    const after = await snapshot(lockClient);
    if (!sameSnapshot(expected, after)) {
      throw safeError("Post-commit table or sequence verification failed.");
    }
    return {
      safetyBackupName,
      tableCount: expected.tables.length,
      residentCount: resident.count,
    };
  } finally {
    if (scratchClient) await scratchClient.end().catch(() => undefined);
    if (scratchCreated) {
      // scratchUrl is assigned only generated UUID names above.
      const cleanupName = scratchUrl.pathname.slice(1);
      if (/^replacement_[0-9a-f]{32}$/.test(cleanupName)) {
        await lockClient.query(`DROP DATABASE ${quoteIdentifier(cleanupName)} WITH (FORCE)`).catch(() => undefined);
      }
    }
    await lockClient.query(`SELECT pg_advisory_unlock(('x' || $1)::bit(64)::bigint)`, [LOCK_KEY]).catch(() => undefined);
    lockClient.release();
    await rm(directory, { recursive: true, force: true });
  }
}

/** Pure helpers exposed only to make malformed-input and SQL-guard unit tests possible. */
export const __devBackupReplacementTest = {
  snapshot,
  inventory,
  preservePublicSchemaRestoreList,
  normalizeRehearsedBackup,
  validateTableColumns,
  validateAppDatabase,
  createScratchClient,
  extractSql,
  normalizePgDumpOwnership,
  verificationSql,
  sameSnapshot,
  buildReplacementTransaction,
};