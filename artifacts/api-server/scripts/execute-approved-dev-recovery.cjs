// Operator-only: exact backup, exact dev target, explicit approval flag.
// No application/UniFi imports. Clearing + restore + data checks share ONE transaction.
const { createRequire } = require("node:module");
const { resolve, join } = require("node:path");
const { readFile, writeFile, mkdtemp, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { gunzipSync } = require("node:zlib");
const { createHash } = require("node:crypto");
const { spawnSync } = require("node:child_process");
const { Client } = createRequire(resolve("lib/db/package.json"))("pg");
const { snapshot } = require("./verify-dev-recovery-backup.cjs");
const base = "dev-recovery-20260922T154203Z";
const dir = join(".local/recovery", base);
const expectedHash = "f9ed8d6499c17e19b5ac1774168215f2f76bb8a4d43a463d762ad1c366e6529a";
const quote = x => `"${x.replaceAll('"', '""')}"`;
const literal = x => `'${x.replaceAll("'", "''")}'`;
const qualified = (schema, name) => `${quote(schema)}.${quote(name)}`;
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const enumNames = [
  "activity_action", "activity_entity_type", "activity_status",
  "console_verification_resident_status", "console_verification_run_status",
  "credential_type", "policy_location", "resident_role", "resident_source",
  "sync_status", "ticket_category", "ticket_priority", "ticket_status", "user_role",
];
const schemaFilter = "n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_%'";
function dataGuards(manifest) {
  return manifest.tables.map(t => `DO $verify$ BEGIN
    IF (SELECT count(*) FROM ${qualified(t.schema, t.table)}) <> ${t.count}
      OR (SELECT encode(sha256(convert_to(coalesce(string_agg(octet_length(row)::text || ':' || row, '' ORDER BY row COLLATE "C"), ''), 'UTF8')), 'hex')
          FROM (SELECT to_jsonb(t)::text AS row FROM ${qualified(t.schema, t.table)} t) rows)
        <> ${literal(t.sha256)}
    THEN RAISE EXCEPTION 'Table data verification failed'; END IF;
  END $verify$;`).concat(manifest.sequences.map(s => `DO $verify$ BEGIN
    IF (SELECT last_value::text <> ${literal(s.last_value)} OR is_called <> ${s.is_called ? "true" : "false"}
        FROM ${qualified(s.schema, s.sequence)})
    THEN RAISE EXCEPTION 'Sequence verification failed'; END IF;
  END $verify$;`)).join("\n");
}
async function catalog(client) {
  const { rows } = await client.query(`SELECT json_build_object(
    'schemas', (SELECT json_agg(nspname ORDER BY nspname) FROM pg_namespace n WHERE ${schemaFilter}),
    'schemaPermissions', (SELECT json_agg(x) FROM (SELECT nspname,nspowner,nspacl FROM pg_namespace n WHERE ${schemaFilter} ORDER BY nspname) x),
    'relations', (SELECT json_agg(x ORDER BY x.schema,x.name) FROM
      (SELECT n.nspname AS schema,c.relname AS name,c.relkind AS kind FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE ${schemaFilter}) x),
    'enums', (SELECT json_agg(t.typname ORDER BY t.typname) FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace WHERE ${schemaFilter} AND t.typtype='e'),
    'otherTypes', (SELECT count(*) FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace WHERE ${schemaFilter} AND t.typtype IN ('d','r','m') OR (${schemaFilter} AND t.typtype='c' AND EXISTS (SELECT 1 FROM pg_class c WHERE c.oid=t.typrelid AND c.relkind='c'))),
    'routines', (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE ${schemaFilter}),
    'extensions', (SELECT json_agg(extname ORDER BY extname) FROM pg_extension),
    'largeObjects', (SELECT count(*) FROM pg_largeobject_metadata)
  ) AS inventory`);
  return rows[0].inventory;
}
async function main() {
  process.umask(0o077);
  const checkOnly = process.argv[2] === "--check-only";
  if (!checkOnly && process.argv[2] !== "--approved-wipe-and-restore-development") throw new Error("Approval flag missing");
  const priorResult = await readFile(join(dir, "approved-restore-result.json"), "utf8").catch(error => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (priorResult) throw new Error("Approved recovery already completed; refusing rerun");
  const verified = spawnSync(process.execPath, [join(__dirname, "dev-recovery.cjs"), "inspect"],
    { env: process.env, stdio: "ignore" });
  if (verified.status !== 0) throw new Error("Development identity check failed");
  const manifest = JSON.parse(await readFile(join(dir, `${base}.manifest.json`), "utf8"));
  const rehearsal = JSON.parse(await readFile(join(dir, "verification.json"), "utf8"));
  const backup = await readFile(join(dir, `${base}.sql.gz`));
  if (createHash("sha256").update(backup).digest("hex") !== expectedHash ||
      manifest.backupSha256 !== expectedHash || rehearsal.backupSha256 !== expectedHash ||
      !rehearsal.passed || !rehearsal.temporaryDatabaseRemoved) throw new Error("Backup approval evidence failed");
  const sql = gunzipSync(backup).toString("utf8");
  if (manifest.tables.length !== 22 || manifest.sequences.length !== 17) throw new Error("Scope mismatch");
  for (const entry of [...manifest.tables, ...manifest.sequences]) {
    if (entry.schema !== "public" || !/^[a-z_]+$/.test(entry.table ?? entry.sequence)) throw new Error("Invalid identifier");
  }
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  let beforeCatalog;
  let beforeOids;
  try {
    const { rows } = await client.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() AND backend_type='client backend'");
    if (rows[0].n !== 0) throw new Error("Other development clients connected");
    if (!equal(await snapshot(client), { tables: manifest.tables, sequences: manifest.sequences })) throw new Error("Newer dev data detected");
    beforeCatalog = await catalog(client);
    if (!equal(beforeCatalog.schemas, ["public"]) || !equal(beforeCatalog.enums, enumNames) ||
        !equal(beforeCatalog.extensions, ["plpgsql"]) || beforeCatalog.otherTypes ||
        beforeCatalog.routines || beforeCatalog.largeObjects ||
        beforeCatalog.relations.some(r => !["r","i","S"].includes(r.kind)) ||
        beforeCatalog.relations.filter(r => r.kind === "i").length !== 40) throw new Error("Unexpected clearing scope");
    beforeOids = (await client.query("SELECT relname,oid::text FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind='r' ORDER BY relname")).rows;
    // Exercise the exact SQL checksum checks read-only before any clearing.
    await client.query("BEGIN READ ONLY");
    try {
      await client.query(dataGuards(manifest));
    } finally {
      await client.query("ROLLBACK");
    }
  } finally {
    await client.end();
  }
  console.log("PASS: verified dev identity, no other clients, unchanged data, exact approved object scope, and backup integrity");
  if (checkOnly) {
    console.log("Read-only preflight passed. Nothing was cleared or restored.");
    return;
  }
  const guard = `DO $target$ BEGIN
    IF current_database() <> 'heliumdb'
      OR (SELECT oid FROM pg_database WHERE datname=current_database()) <> 16384
      OR (SELECT system_identifier::text FROM pg_control_system()) <> '7637277438588342294'
      OR EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() AND backend_type='client backend')
    THEN RAISE EXCEPTION 'Development isolation/identity guard failed'; END IF;
  END $target$;`;
  const tables = manifest.tables.map(t => qualified(t.schema,t.table)).join(", ");
  const commands = [
    "SET lock_timeout='5s';", guard,
    `LOCK TABLE ${tables} IN ACCESS EXCLUSIVE MODE;`,
    dataGuards(manifest),
    // One DROP covers internal table dependencies. RESTRICT aborts unexpected ones.
    `DROP TABLE ${tables} RESTRICT;`,
    ...manifest.sequences.map(s => `DROP SEQUENCE IF EXISTS ${qualified(s.schema,s.sequence)} RESTRICT;`),
    `DROP TYPE ${enumNames.map(n => qualified("public",n)).join(", ")} RESTRICT;`,
    sql, dataGuards(manifest), guard,
  ].join("\n");
  const temp = await mkdtemp(join(tmpdir(), "approved-dev-recovery-"));
  try {
    const file = join(temp, "recovery.sql");
    await writeFile(file, commands, { mode: 0o600 });
    const result = spawnSync("psql", ["--dbname", process.env.DATABASE_URL, "-X", "--no-password",
      "--set", "ON_ERROR_STOP=on", "--single-transaction", "--file", file],
    { encoding: "utf8", stdio: ["ignore", "ignore", "pipe"], maxBuffer: 1024 * 1024 });
    if (result.status !== 0) throw new Error("Recovery transaction failed; keep development stopped");
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
  console.log("PASS: approved tables, sequences and enums cleared and restored; in-transaction data checks passed");
  const after = new Client({ connectionString: process.env.DATABASE_URL });
  await after.connect();
  try {
    const state = await snapshot(after);
    if (!equal(state, { tables: manifest.tables, sequences: manifest.sequences })) throw new Error("Post-restore data mismatch");
    if (!equal(await catalog(after), beforeCatalog)) throw new Error("Post-restore object or schema-permission mismatch");
    const afterOids = (await after.query("SELECT relname,oid::text FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind='r' ORDER BY relname")).rows;
    if (afterOids.some((t,i) => t.relname !== beforeOids[i].relname || t.oid === beforeOids[i].oid)) throw new Error("Table recreation evidence mismatch");
    await writeFile(join(dir,"approved-restore-result.json"), JSON.stringify({
      completedAt: new Date().toISOString(), backup: `${base}.sql.gz`, backupSha256: expectedHash,
      environment: "development", approvedScope: { tables:22, sequences:17, enums:14 },
      tableCountsAndChecksumsMatch: true, sequenceStatesMatch: true,
      objectInventoryAndSchemaPermissionsMatch: true, allTablesRecreated: true,
      databaseAndPublicSchemaPreserved: true, applicationRestarted: false,
    }, null, 2) + "\n", { mode:0o600, flag:"wx" });
  } finally {
    await after.end();
  }
  console.log("PASS: all 22 table counts/checksums and 17 sequences match; objects and schema permissions preserved; all 22 tables were recreated");
  console.log("Recovery completed and verified. Keep development stopped until the restart step.");
}
main().catch(() => {
  console.error("Recovery stopped. Do not restart development. Check safe PASS messages and the recovery report; SQL, credentials and resident data are withheld.");
  process.exitCode = 1;
});