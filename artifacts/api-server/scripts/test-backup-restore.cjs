// Non-destructive rehearsal: only the uniquely named scratch database is modified.
const { spawnSync } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { Writable } = require("node:stream");
const { gunzipSync, gzipSync } = require("node:zlib");
const { ZipArchive } = require("archiver");
const AdmZip = require("adm-zip");

async function main() {
  const service = require(process.argv[2]);
  const source = process.env.DATABASE_URL;
  if (!source) throw new Error("Database connection is unavailable");
  const scratch = `backup_test_${randomUUID().replaceAll("-", "")}`;
  const target = new URL(source);
  target.pathname = `/${scratch}`;
  function sql(connection, query) {
    const result = spawnSync("psql", ["--dbname", connection, "-X", "-At", "-v", "ON_ERROR_STOP=1", "-c", query], {
      encoding: "utf8", maxBuffer: 10 * 1024 * 1024,
    });
    if (result.status !== 0) throw new Error("Database test command failed (connection details withheld)");
    return result.stdout.trim();
  }
  const baselineQuery = "SELECT json_build_object('residents',(SELECT count(*) FROM residents),'vehicles',(SELECT count(*) FROM vehicles))";
  const before = sql(source, baselineQuery);
  const backups = await service.listBackups();
  if (!backups.length) throw new Error("No backup available");
  const selected = backups[0];
  console.log(`Testing stored backup: ${selected.name}`);
  const chunks = [];
  const archive = new ZipArchive({ zlib: { level: 1 } });
  const sink = new Writable({ write(chunk, _encoding, done) { chunks.push(chunk); done(); } });
  const finished = new Promise((resolve, reject) => {
    sink.on("finish", resolve);
    sink.on("error", reject);
    archive.on("error", reject);
  });
  archive.pipe(sink);
  await service.streamSingleBackupAsZip(selected.key, archive);
  await archive.finalize();
  await finished;
  const zip = Buffer.concat(chunks);
  const entries = new AdmZip(zip).getEntries();
  if (entries.length !== 1) throw new Error("Expected a single backup in the ZIP");
  const dump = gunzipSync(entries[0].getData()).toString("utf8");
  const expected = [];
  for (const match of dump.matchAll(/^COPY (public\.[^\n]+?) \([^\n]+\) FROM stdin;\n([\s\S]*?)^\\\.\r?$/gm)) {
    expected.push([match[1], match[2] === "" ? 0 : match[2].split("\n").length - 1]);
  }
  if (!expected.length) throw new Error("No table data found in backup");
  console.log(`PASS: downloaded ZIP and decompressed SQL; ${expected.length} table sections`);
  let created = false;
  try {
    sql(source, `CREATE DATABASE "${scratch}" TEMPLATE template0`);
    created = true;
    process.env.DATABASE_URL = target.toString();
    await service.restoreFromZip(zip);
    console.log("Restore function returned; checking table counts");
    for (const [table, count] of expected) {
      if (!/^public\.(?:"[a-zA-Z0-9_]+"|[a-zA-Z0-9_]+)$/.test(table)) throw new Error("Unexpected table identifier");
      const actual = Number(sql(target.toString(), `SELECT count(*) FROM ${table}`));
      if (actual !== count) throw new Error(`Restored row count mismatch: ${table} expected ${count}, got ${actual}`);
    }
    console.log(`PASS: restored all ${expected.length} tables with matching backup row counts`);
    console.log("Restored key counts:", sql(target.toString(), baselineQuery));
    const fingerprint = () => expected.map(([table]) => sql(target.toString(),
      `SELECT md5(coalesce(string_agg(row_to_json(t)::text, E'\\n' ORDER BY row_to_json(t)::text), '')) FROM ${table} t`,
    )).join(":");
    const restoredFingerprint = fingerprint();
    // Existing tables must produce an explicit error, never a false success.
    let rejected = false;
    try { await service.restoreFromZip(zip); } catch { rejected = true; }
    console.log(rejected
      ? "PASS: restoring over existing tables was explicitly rejected"
      : "FAIL: restoring over existing tables reported success despite SQL conflicts");
    if (!rejected) throw new Error("Conflict restore was not rejected");
    if (fingerprint() !== restoredFingerprint) throw new Error("Conflict restore changed existing data");

    async function expectRejected(label, operation) {
      let failed = false;
      try { await operation(); } catch { failed = true; }
      if (!failed) throw new Error(`${label} incorrectly succeeded`);
      console.log(`PASS: ${label} rejected`);
    }
    const partialSql = Buffer.from("CREATE TABLE public.restore_atomicity_probe (id integer);\nINSERT INTO public.restore_atomicity_probe VALUES (1);\nSELECT * FROM public.deliberately_missing_restore_table;\n");
    await expectRejected("mid-restore SQL failure", () => service.restoreFromSqlGz(gzipSync(partialSql)));
    if (sql(target.toString(), "SELECT to_regclass('public.restore_atomicity_probe') IS NULL") !== "t") {
      throw new Error("Partial SQL changes were not rolled back");
    }
    console.log("PASS: table creation and insert before SQL failure both rolled back");
    const corrupt = gzipSync(Buffer.from("CREATE TABLE public.corrupt_restore_probe (id integer);\n"));
    corrupt[corrupt.length - 8] ^= 0xff;
    await expectRejected("corrupted gzip", () => service.restoreFromSqlGz(corrupt));
    await expectRejected("truncated gzip", () => service.restoreFromSqlGz(corrupt.subarray(0, -10)));
    if (sql(target.toString(), "SELECT to_regclass('public.corrupt_restore_probe') IS NULL") !== "t") {
      throw new Error("Corrupt backup executed SQL");
    }
    const multiple = new AdmZip();
    multiple.addFile("one.sql.gz", gzipSync(partialSql));
    multiple.addFile("two.sql.gz", gzipSync(partialSql));
    await expectRejected("multiple-backup ZIP", () => service.restoreFromZip(multiple.toBuffer()));
    const empty = new AdmZip();
    empty.addFile("readme.txt", Buffer.from("Not a backup"));
    await expectRejected("ZIP without SQL backup", () => service.restoreFromZip(empty.toBuffer()));
    await expectRejected("invalid ZIP", () => service.restoreFromZip(Buffer.from("not a zip")));
    if (fingerprint() !== restoredFingerprint) throw new Error("Failure tests changed restored data");
    console.log("PASS: all restored table contents unchanged after failure tests");
  } finally {
    process.env.DATABASE_URL = source;
    if (created) {
      sql(source, `DROP DATABASE "${scratch}" WITH (FORCE)`);
      console.log("Temporary test database removed");
    }
    const after = sql(source, baselineQuery);
    if (before !== after) throw new Error("Dev baseline counts changed during test");
    console.log("PASS: original dev resident and vehicle counts unchanged");
  }
}
main().catch((error) => {
  if (/^(Restored row count mismatch:|Unexpected table identifier|Database test command failed)/.test(error.message)) {
    console.error(error.message);
  } else {
    console.error("Failure category:", error.name, /psql exited \d+/.exec(error.message)?.[0] ?? "restore execution");
  }
  console.error("Backup rehearsal failed; inspect test progress above. No connection values or resident data logged.");
  process.exitCode = 1;
});