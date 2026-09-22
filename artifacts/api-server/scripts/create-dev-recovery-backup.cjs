// Standalone, read-only database backup. Does not import or start the application.
const { createRequire } = require("node:module");
const { resolve, join } = require("node:path");
const { mkdir, writeFile, chmod } = require("node:fs/promises");
const { createReadStream, createWriteStream } = require("node:fs");
const { spawn, spawnSync } = require("node:child_process");
const { pipeline } = require("node:stream/promises");
const { Writable } = require("node:stream");
const { createGzip, createGunzip } = require("node:zlib");
const { createHash } = require("node:crypto");
const { Client } = createRequire(resolve("lib/db/package.json"))("pg");
const { Storage } = require("@google-cloud/storage");
const { ZipArchive } = require("archiver");
const quote = s => `"${s.replaceAll('"', '""')}"`;

async function fileHash(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}
async function main() {
  process.umask(0o077);
  const check = spawnSync(process.execPath, [join(__dirname, "dev-recovery.cjs"), "inspect"],
    { env: { ...process.env, NODE_ENV: "development" }, stdio: "ignore" });
  if (check.status !== 0) throw new Error("Target verification failed");
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  const base = `dev-recovery-${stamp}`;
  const dir = join(".local", "recovery", base);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const sqlGz = join(dir, `${base}.sql.gz`);
  const manifestPath = join(dir, `${base}.manifest.json`);
  const zipPath = join(dir, `${base}.zip`);
  const assertNoClients = async () => {
    const { rows } = await client.query("SELECT count(*)::int AS count FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() AND backend_type='client backend'");
    if (rows[0].count !== 0) throw new Error("Other database clients are connected");
  };
  const manifest = {
    format: 1, createdAt: new Date().toISOString(), environment: "development",
    backupFile: `${base}.sql.gz`,
    checksumAlgorithm: "SHA-256 of UTF-8 to_jsonb(row)::text ordered with COLLATE C, each row prefixed by UTF-8 byte length plus colon",
    tables: [], sequences: [],
  };
  try {
    await assertNoClients();
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const { rows: snapshots } = await client.query("SELECT pg_export_snapshot() AS snapshot");
    const pg = spawn("pg_dump", ["--dbname", process.env.DATABASE_URL, "--no-password",
      "--format=plain", "--snapshot", snapshots[0].snapshot],
    { stdio: ["ignore", "pipe", "pipe"] });
    pg.stderr.resume();
    const completed = new Promise((yes, no) => {
      pg.on("error", () => no(new Error("pg_dump failed to start")));
      pg.on("close", code => code === 0 ? yes() : no(new Error("pg_dump failed")));
    });
    await Promise.all([completed, pipeline(pg.stdout, createGzip({ level: 9 }),
      createWriteStream(sqlGz, { mode: 0o600, flags: "wx" }))]);
    const { rows: tables } = await client.query(`SELECT schemaname, tablename FROM pg_tables
      WHERE schemaname NOT IN ('pg_catalog','information_schema')
      ORDER BY schemaname,tablename`);
    for (const { schemaname, tablename } of tables) {
      const { rows } = await client.query(`SELECT to_jsonb(t)::text AS row
        FROM ${quote(schemaname)}.${quote(tablename)} t ORDER BY (to_jsonb(t)::text) COLLATE "C"`);
      const hash = createHash("sha256");
      for (const { row } of rows) hash.update(`${Buffer.byteLength(row, "utf8")}:`).update(row);
      manifest.tables.push({ schema: schemaname, table: tablename, count: rows.length, sha256: hash.digest("hex") });
    }
    const { rows: sequences } = await client.query("SELECT schemaname,sequencename FROM pg_sequences ORDER BY schemaname,sequencename");
    for (const { schemaname, sequencename } of sequences) {
      const { rows } = await client.query(`SELECT last_value::text,is_called FROM ${quote(schemaname)}.${quote(sequencename)}`);
      manifest.sequences.push({ schema: schemaname, sequence: sequencename, ...rows[0] });
    }
    await assertNoClients();
    await client.query("COMMIT");
  } finally {
    await client.end();
  }
  // Validate the entire gzip without writing plaintext resident data to disk.
  await pipeline(createReadStream(sqlGz), createGunzip(), new Writable({
    write(_chunk, _encoding, done) { done(); },
  }));
  manifest.backupSha256 = await fileHash(sqlGz);
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  const archive = new ZipArchive({ zlib: { level: 1 } });
  const zipped = pipeline(archive, createWriteStream(zipPath, { mode: 0o600, flags: "wx" }));
  archive.file(sqlGz, { name: manifest.backupFile });
  archive.file(manifestPath, { name: `${base}.manifest.json` });
  await Promise.all([archive.finalize(), zipped]);
  const storage = new Storage({
    credentials: {
      audience: "replit", subject_token_type: "access_token",
      token_url: "http://127.0.0.1:1106/token", type: "external_account",
      credential_source: { url: "http://127.0.0.1:1106/credential", format: { type: "json", subject_token_field_name: "access_token" } },
      universe_domain: "googleapis.com",
    }, projectId: "",
  });
  if (!process.env.DEFAULT_OBJECT_STORAGE_BUCKET_ID) throw new Error("Storage unavailable");
  const bucket = storage.bucket(process.env.DEFAULT_OBJECT_STORAGE_BUCKET_ID);
  // Separate prefix avoids the normal 14-backup pruning routine. Never make public.
  const prefix = `recovery/dev/${base}`;
  for (const path of [sqlGz, manifestPath, zipPath]) {
    const name = path.split("/").pop();
    await bucket.upload(path, { destination: `${prefix}/${name}`, resumable: false,
      preconditionOpts: { ifGenerationMatch: 0 } });
    const [downloaded] = await bucket.file(`${prefix}/${name}`).download();
    if (createHash("sha256").update(downloaded).digest("hex") !== await fileHash(path)) {
      throw new Error("Stored recovery copy failed checksum verification");
    }
    await chmod(path, 0o600);
  }
  const report = { backup: sqlGz, manifest: manifestPath, download: zipPath,
    storagePrefix: prefix, backupSha256: manifest.backupSha256,
    tables: manifest.tables.map(({ table, count }) => ({ table, count })),
    sequenceCount: manifest.sequences.length, storageReadbackVerified: true };
  await writeFile(join(dir, "completion.json"), JSON.stringify(report, null, 2) + "\n", { mode: 0o600 });
  console.log(JSON.stringify(report, null, 2));
}
main().catch(() => {
  console.error("Backup did not complete. Keep development stopped. No database objects were cleared. Inspect safe progress before retrying; database contents and credentials are withheld.");
  process.exitCode = 1;
});