// Restores only into a uniquely named disposable database. Never starts app jobs.
const { createRequire } = require("node:module");
const { resolve, join } = require("node:path");
const { readFile, writeFile } = require("node:fs/promises");
const { spawnSync } = require("node:child_process");
const { createHash, randomUUID } = require("node:crypto");
const { Client } = createRequire(resolve("lib/db/package.json"))("pg");
const quote = value => `"${value.replaceAll('"', '""')}"`;
const expectedHash = "f9ed8d6499c17e19b5ac1774168215f2f76bb8a4d43a463d762ad1c366e6529a";
const dir = ".local/recovery/dev-recovery-20260922T154203Z";
const base = "dev-recovery-20260922T154203Z";

async function snapshot(client) {
  await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  try {
    const { rows: tables } = await client.query(`SELECT schemaname,tablename FROM pg_tables
      WHERE schemaname NOT IN ('pg_catalog','information_schema') ORDER BY schemaname,tablename`);
    const result = { tables: [], sequences: [] };
    for (const { schemaname, tablename } of tables) {
      const { rows } = await client.query(`SELECT to_jsonb(t)::text AS row FROM
        ${quote(schemaname)}.${quote(tablename)} t ORDER BY (to_jsonb(t)::text) COLLATE "C"`);
      const hash = createHash("sha256");
      for (const { row } of rows) hash.update(`${Buffer.byteLength(row, "utf8")}:`).update(row);
      result.tables.push({ schema: schemaname, table: tablename, count: rows.length, sha256: hash.digest("hex") });
    }
    const { rows: sequences } = await client.query("SELECT schemaname,sequencename FROM pg_sequences ORDER BY schemaname,sequencename");
    for (const { schemaname, sequencename } of sequences) {
      const { rows } = await client.query(`SELECT last_value::text,is_called FROM ${quote(schemaname)}.${quote(sequencename)}`);
      result.sequences.push({ schema: schemaname, sequence: sequencename, ...rows[0] });
    }
    return result;
  } finally {
    await client.query("ROLLBACK");
  }
}
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);

async function main() {
  process.umask(0o077);
  const check = spawnSync(process.execPath, [join(__dirname, "dev-recovery.cjs"), "inspect"],
    { env: process.env, stdio: "ignore" });
  if (check.status !== 0) throw new Error("Development identity verification failed");
  const manifest = JSON.parse(await readFile(join(dir, `${base}.manifest.json`), "utf8"));
  const backup = await readFile(join(dir, `${base}.sql.gz`));
  const hash = createHash("sha256").update(backup).digest("hex");
  if (hash !== expectedHash || hash !== manifest.backupSha256) throw new Error("Exact backup hash mismatch");
  console.log("PASS: exact step-3 backup SHA-256 verified");
  const expected = { tables: manifest.tables, sequences: manifest.sequences };
  const source = process.env.DATABASE_URL;
  const admin = new Client({ connectionString: source });
  const scratch = `recovery_verify_${randomUUID().replaceAll("-", "")}`;
  const target = new URL(source);
  target.pathname = `/${scratch}`;
  let created = false;
  let before;
  let restored;
  let after;
  let removed = false;
  let client;
  await admin.connect();
  try {
    const { rows } = await admin.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() AND backend_type='client backend'");
    if (rows[0].n !== 0) throw new Error("Other dev database clients are connected");
    before = await snapshot(admin);
    if (!equal(before, expected)) throw new Error("Current dev differs from the final backup; stop before recovery");
    console.log("PASS: current development contents and sequences still match final backup");
    await writeFile(join(dir, "temporary-database.json"), JSON.stringify({ database: scratch, createdAt: new Date().toISOString() }), { mode: 0o600 });
    await admin.query(`CREATE DATABASE ${quote(scratch)} TEMPLATE template0`);
    created = true;
    // Only load the bundled backup library, never the server entrypoint.
    // Disable the development logger's worker transport in a /tmp bundle.
    // This changes logging only; DATABASE_URL still targets the scratch database.
    const previousMode = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    let service;
    try {
      service = require(resolve(process.argv[2]));
    } finally {
      if (previousMode === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = previousMode;
    }
    process.env.DATABASE_URL = target.toString();
    try {
      await service.restoreFromSqlGz(backup);
    } finally {
      process.env.DATABASE_URL = source;
    }
    client = new Client({ connectionString: target.toString() });
    await client.connect();
    const { rows: identity } = await client.query("SELECT current_database() AS name");
    if (identity[0].name !== scratch) throw new Error("Scratch database target mismatch");
    restored = await snapshot(client);
    if (!equal(restored.tables, expected.tables)) throw new Error("Restored table counts or checksums differ");
    if (!equal(restored.sequences, expected.sequences)) throw new Error("Restored sequence state differs");
    console.log(`PASS: all ${restored.tables.length} table counts and SHA-256 checksums match`);
    console.log(`PASS: all ${restored.sequences.length} sequence values and is_called flags match`);
  } finally {
    process.env.DATABASE_URL = source;
    if (client) await client.end();
    try {
      if (created) {
        // This identifier was generated here, not supplied by caller or backup.
        if (!/^recovery_verify_[0-9a-f]{32}$/.test(scratch)) throw new Error("Unsafe cleanup target");
        await admin.query(`DROP DATABASE ${quote(scratch)} WITH (FORCE)`);
        const { rows } = await admin.query("SELECT count(*)::int AS n FROM pg_database WHERE datname=$1", [scratch]);
        removed = rows[0].n === 0;
        if (!removed) throw new Error("Temporary database cleanup failed");
        console.log("PASS: only the generated temporary database was removed");
      }
      if (before) {
        after = await snapshot(admin);
        if (!equal(before, after)) throw new Error("Development data changed during verification");
        console.log("PASS: all original dev table checksums and sequences unchanged");
      }
    } finally {
      await admin.end();
    }
  }
  const report = {
    verifiedAt: new Date().toISOString(), backup: `${base}.sql.gz`, backupSha256: hash,
    passed: true, tableCount: restored.tables.length, sequenceCount: restored.sequences.length,
    tableCountsAndChecksumsMatch: true, sequenceStatesMatch: true,
    originalDevUnchanged: equal(before, after), temporaryDatabaseRemoved: removed,
    tables: restored.tables, sequences: restored.sequences,
  };
  await writeFile(join(dir, "verification.json"), JSON.stringify(report, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  console.log(`Verification report saved: ${dir}/verification.json`);
}
module.exports = { snapshot };
if (require.main === module) main().catch(() => {
  console.error("Verification failed. STOP: do not clear dev. Review safe PASS messages above. No connection details or resident data logged.");
  process.exitCode = 1;
});