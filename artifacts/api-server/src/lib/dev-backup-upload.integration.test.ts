import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { readFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test, { after } from "node:test";
import { pool } from "@workspace/db";
import { __devBackupReplacementTest as subject } from "./dev-backup-replacement";

const restoreFile = process.env.RESTORE_REHEARSAL_FILE;
const expectedIdentity = {
  system: "7637277438588342294",
  database: "heliumdb",
  oid: "16384",
};
const scratchPattern = /^backup_upload_test_[0-9a-f]{32}$/;

after(async () => {
  await pool.end();
});

function runPsql(databaseUrl: string, filename: string): void {
  const result = spawnSync("psql", [
    "--dbname", databaseUrl,
    "--no-psqlrc",
    "--no-password",
    "--set", "ON_ERROR_STOP=on",
    "--single-transaction",
    "--file", filename,
  ], { stdio: "ignore" });
  assert.equal(result.status, 0, "private scratch restore failed");
}

test("uploaded backup survives both rehearsals and scratch-only atomic replacement",
  { skip: !restoreFile }, async () => {
    const databaseUrl = process.env.DATABASE_URL;
    assert.ok(databaseUrl, "database configuration is required");

    const suffix = randomUUID().replaceAll("-", "");
    const sourceName = `backup_upload_test_${suffix}`;
    const targetName = `backup_upload_test_${randomUUID().replaceAll("-", "")}`;
    const sourceUrl = new URL(databaseUrl);
    const targetUrl = new URL(databaseUrl);
    sourceUrl.pathname = `/${sourceName}`;
    targetUrl.pathname = `/${targetName}`;
    const directory = await mkdtemp(join(tmpdir(), "backup-upload-test-"));
    const admin = await pool.connect();
    let sourceCreated = false;
    let targetCreated = false;
    let sourceClient: ReturnType<typeof subject.createScratchClient> | undefined;
    let targetClient: ReturnType<typeof subject.createScratchClient> | undefined;
    let stage = "cluster validation";

    try {
      const { rows } = await admin.query(`SELECT
        (SELECT system_identifier::text FROM pg_control_system()) AS system,
        current_database() AS database,
        (SELECT oid::text FROM pg_database WHERE datname=current_database()) AS oid`);
      assert.ok(rows[0]?.system === expectedIdentity.system &&
        rows[0]?.database === expectedIdentity.database &&
        rows[0]?.oid === expectedIdentity.oid,
      "refusing scratch test on an unpinned cluster");

      stage = "scratch database creation";
      await admin.query(`CREATE DATABASE "${sourceName}" TEMPLATE template0`);
      sourceCreated = true;
      await admin.query(`CREATE DATABASE "${targetName}" TEMPLATE template0`);
      targetCreated = true;

      stage = "uploaded backup extraction";
      const uploaded = await readFile(restoreFile!);
      const extracted = await subject.extractSql(uploaded, basename(restoreFile!));
      stage = "uploaded backup ownership normalization";
      const rehearsable = subject.normalizePgDumpOwnership(extracted);
      const sourceFile = join(directory, "source.sql");
      await writeFile(sourceFile, rehearsable, { mode: 0o600, flag: "wx" });

      stage = "source rehearsal";
      runPsql(sourceUrl.toString(), sourceFile);
      sourceClient = subject.createScratchClient(sourceUrl.toString());
      await sourceClient.connect();
      await subject.validateAppDatabase(sourceClient, true, true);
      const expected = await subject.snapshot(sourceClient);

      stage = "ownership-neutral normalization";
      const normalized = await subject.normalizeRehearsedBackup(sourceUrl.toString(), directory);
      const normalizedFile = join(directory, "normalized-target.sql");
      await writeFile(normalizedFile, normalized, { mode: 0o600, flag: "wx" });

      stage = "normalized rehearsal";
      runPsql(targetUrl.toString(), normalizedFile);
      targetClient = subject.createScratchClient(targetUrl.toString());
      await targetClient.connect();
      const liveInventory = await subject.validateAppDatabase(targetClient);
      const liveState = await subject.snapshot(targetClient);
      assert.deepEqual(liveState, expected, "normalized rehearsal snapshot differs");

      const { rows: metadataRows } = await targetClient.query(`SELECT
        nspowner::regrole::text AS owner,
        coalesce(nspacl::text, '') AS acl
        FROM pg_namespace WHERE nspname='public'`);
      const publicMetadata = metadataRows[0];
      const { rows: targetIdentityRows } = await targetClient.query(`SELECT
        (SELECT system_identifier::text FROM pg_control_system()) AS system,
        current_database() AS database,
        (SELECT oid::text FROM pg_database WHERE datname=current_database()) AS oid`);
      const targetIdentity = targetIdentityRows[0];
      assert.ok(targetIdentity?.system === expectedIdentity.system &&
        targetIdentity?.database === targetName &&
        /^[0-9]+$/.test(String(targetIdentity?.oid)),
      "scratch target identity check failed");

      stage = "atomic scratch replacement";
      const identityGuard = `DO $scratch$ BEGIN
        IF current_database() <> '${targetName}'
          OR (SELECT oid::text FROM pg_database WHERE datname=current_database()) <> '${targetIdentity.oid}'
          OR (SELECT system_identifier::text FROM pg_control_system()) <> '${expectedIdentity.system}'
        THEN RAISE EXCEPTION 'Scratch identity guard failed'; END IF;
      END $scratch$;`;
      const transaction = subject.buildReplacementTransaction({
        liveInventory,
        liveState,
        restoredState: expected,
        normalizedSql: normalized,
        identityGuard,
      });
      const transactionFile = join(directory, "scratch-replacement.sql");
      await writeFile(transactionFile, transaction, { mode: 0o600, flag: "wx" });
      runPsql(targetUrl.toString(), transactionFile);

      stage = "post-replacement verification";
      await subject.validateAppDatabase(targetClient);
      assert.deepEqual(await subject.snapshot(targetClient), expected,
        "post-replacement snapshot differs");
      const { rows: afterMetadataRows } = await targetClient.query(`SELECT
        nspowner::regrole::text AS owner,
        coalesce(nspacl::text, '') AS acl
        FROM pg_namespace WHERE nspname='public'`);
      assert.deepEqual(afterMetadataRows[0], publicMetadata,
        "public schema owner or ACL changed");
      const { rows: systemRows } = await targetClient.query(
        "SELECT count(*)::int AS count FROM pg_namespace WHERE nspname='_system'",
      );
      assert.equal(systemRows[0]?.count, 0, "normalized target retained _system");

      const rowCount = expected.tables.reduce((total, table) => total + table.count, 0);
      console.log(`backup rehearsal check passed: ${expected.tables.length} tables, ` +
        `${expected.sequences.length} sequences, ${rowCount} rows`);
    } catch {
      throw new Error(`backup rehearsal failed during ${stage}`);
    } finally {
      if (targetClient) await targetClient.end().catch(() => undefined);
      if (sourceClient) await sourceClient.end().catch(() => undefined);
      if (targetCreated && scratchPattern.test(targetName)) {
        await admin.query(`DROP DATABASE "${targetName}" WITH (FORCE)`).catch(() => undefined);
      }
      if (sourceCreated && scratchPattern.test(sourceName)) {
        await admin.query(`DROP DATABASE "${sourceName}" WITH (FORCE)`).catch(() => undefined);
      }
      admin.release();
      await rm(directory, { recursive: true, force: true });
    }
  });