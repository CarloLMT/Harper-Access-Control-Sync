import assert from "node:assert/strict";
import test from "node:test";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { pool } from "@workspace/db";
import { __devBackupReplacementTest as subject } from "./dev-backup-replacement";

const enabled = process.env.DEV_BACKUP_REPLACEMENT_SCRATCH_TEST === "1";
const expectedIdentity = {
  system: "7637277438588342294",
  database: "heliumdb",
  oid: "16384",
};

function rowHash(rows: string[]): string {
  const hash = createHash("sha256");
  for (const row of rows.sort((a, b) => Buffer.from(a).compare(Buffer.from(b)))) {
    hash.update(`${Buffer.byteLength(row)}:`).update(row);
  }
  return hash.digest("hex");
}

test("scratch replacement commits atomically and failed post-guard rolls everything back",
  { skip: !enabled }, async () => {
    const source = process.env.DATABASE_URL;
    assert.ok(source, "DATABASE_URL is required");
    const admin = await pool.connect();
    const scratch = `replacement_test_${randomUUID().replaceAll("-", "")}`;
    const target = new URL(source);
    target.pathname = `/${scratch}`;
    const directory = await mkdtemp(join(tmpdir(), "replacement-builder-test-"));
    let created = false;
    try {
      const { rows } = await admin.query(`SELECT
        (SELECT system_identifier::text FROM pg_control_system()) AS system,
        current_database() AS database,
        (SELECT oid::text FROM pg_database WHERE datname=current_database()) AS oid`);
      assert.deepEqual(rows[0], expectedIdentity, "refusing scratch test on an unpinned cluster");
      // Read-only validation of the migrated development schema. A compatible
      // live schema must not be rejected solely for its physical column order.
      await admin.query("BEGIN READ ONLY");
      try {
        await subject.validateAppDatabase(admin, false);
      } finally {
        await admin.query("ROLLBACK");
      }
      await admin.query(`CREATE DATABASE "${scratch}" TEMPLATE template0`);
      created = true;

      const liveRow = '{"id": 1, "value": "original"}';
      const restoredValue = "restored literal: CREATE SCHEMA public;";
      const restoredRow = `{"id": 7, "value": "${restoredValue}"}`;
      const liveState = {
        tables: [{ schema: "public", table: "sample", count: 1, sha256: rowHash([liveRow]) }],
        sequences: [{ schema: "public", sequence: "sample_id_seq", last_value: "1", is_called: true }],
      };
      const restoredState = {
        tables: [{ schema: "public", table: "sample", count: 1, sha256: rowHash([restoredRow]) }],
        sequences: [{ schema: "public", sequence: "sample_id_seq", last_value: "7", is_called: true }],
      };
      const inventory = {
        schemas: ["public"],
        relations: [
          { schema: "public", name: "sample", kind: "r" },
          { schema: "public", name: "sample_pkey", kind: "i" },
          { schema: "public", name: "sample_id_seq", kind: "S" },
        ],
        enums: [],
        otherTypes: 0,
        routines: 0,
        extensions: ["plpgsql"],
        largeObjects: 0,
      };
      const guard = `DO $guard$ BEGIN IF current_database() <> '${scratch}'
        THEN RAISE EXCEPTION 'scratch mismatch'; END IF; END $guard$;`;

      const sourceSetup = join(directory, "source.sql");
      await writeFile(sourceSetup, `CREATE TABLE public.sample (id serial PRIMARY KEY, value text NOT NULL);
        INSERT INTO public.sample (id, value) VALUES (7, '${restoredValue}');
        SELECT pg_catalog.setval('public.sample_id_seq', 7, true);
        COMMENT ON TABLE public.sample IS 'CREATE SCHEMA public; is literal table metadata';
        COMMENT ON SCHEMA public IS 'source schema comment must not be imported';
        REVOKE CREATE ON SCHEMA public FROM PUBLIC;`, { mode: 0o600 });
      assert.equal(spawnSync("psql", ["--dbname", target.toString(), "-X", "--no-password",
        "-v", "ON_ERROR_STOP=on", "-f", sourceSetup], { stdio: "ignore" }).status, 0);

      const schemaMetadata = async () => {
        const client = subject.createScratchClient(target.toString());
        await client.connect();
        try {
          const { rows } = await client.query(`SELECT
            nspowner::regrole::text AS owner,
            coalesce(nspacl::text, '') AS acl,
            coalesce(obj_description(oid, 'pg_namespace'), '') AS comment
            FROM pg_namespace WHERE nspname='public'`);
          return rows[0];
        } finally {
          await client.end();
        }
      };
      const sourceMetadata = await schemaMetadata();
      const normalized = await subject.normalizeRehearsedBackup(target.toString(), directory);
      assert.ok(normalized.includes(restoredValue),
        "SQL-looking table data must survive normalization unchanged");
      assert.match(normalized,
        /COMMENT ON TABLE public\.sample IS 'CREATE SCHEMA public; is literal table metadata';/,
        "SQL-looking table comments must not be treated as schema-level TOC entries");

      const destinationSetup = join(directory, "destination.sql");
      await writeFile(destinationSetup, `DROP TABLE public.sample;
        CREATE TABLE public.sample (id serial PRIMARY KEY, value text NOT NULL);
        INSERT INTO public.sample (value) VALUES ('original');
        COMMENT ON SCHEMA public IS 'destination schema comment must be preserved';
        GRANT CREATE ON SCHEMA public TO PUBLIC;`, { mode: 0o600 });
      assert.equal(spawnSync("psql", ["--dbname", target.toString(), "-X", "--no-password",
        "-v", "ON_ERROR_STOP=on", "-f", destinationSetup], { stdio: "ignore" }).status, 0);
      const destinationMetadata = await schemaMetadata();
      assert.equal(destinationMetadata.owner, sourceMetadata.owner);
      assert.notEqual(destinationMetadata.acl, sourceMetadata.acl);
      assert.notEqual(destinationMetadata.comment, sourceMetadata.comment);

      const replacement = subject.buildReplacementTransaction({
        liveInventory: inventory,
        liveState,
        restoredState,
        normalizedSql: normalized,
        identityGuard: guard,
      });
      const replacementFile = join(directory, "replacement.sql");
      await writeFile(replacementFile, replacement, { mode: 0o600 });
      assert.equal(spawnSync("psql", ["--dbname", target.toString(), "-X", "--no-password",
        "-v", "ON_ERROR_STOP=on", "--single-transaction", "-f", replacementFile],
      { stdio: "ignore" }).status, 0);

      const verify = spawnSync("psql", ["--dbname", target.toString(), "-X", "--no-password",
        "-At", "-c", "SELECT id||':'||value FROM public.sample"], { encoding: "utf8" });
      assert.equal(verify.stdout.trim(), `7:${restoredValue}`);
      assert.deepEqual(await schemaMetadata(), destinationMetadata,
        "replacement must preserve the destination public schema owner, ACL, and comment");
      const tableComment = spawnSync("psql", ["--dbname", target.toString(), "-X", "--no-password",
        "-At", "-c", "SELECT obj_description('public.sample'::regclass, 'pg_class')"],
      { encoding: "utf8" });
      assert.equal(tableComment.stdout.trim(), "CREATE SCHEMA public; is literal table metadata");

      const impossible = structuredClone(restoredState);
      impossible.tables[0].sha256 = "0".repeat(64);
      const rollbackSql = subject.buildReplacementTransaction({
        liveInventory: inventory,
        liveState: restoredState,
        restoredState: impossible,
        normalizedSql: normalized.replaceAll(restoredValue, "must_rollback"),
        identityGuard: guard,
      });
      const rollbackFile = join(directory, "rollback.sql");
      await writeFile(rollbackFile, rollbackSql, { mode: 0o600 });
      assert.notEqual(spawnSync("psql", ["--dbname", target.toString(), "-X", "--no-password",
        "-v", "ON_ERROR_STOP=on", "--single-transaction", "-f", rollbackFile],
      { stdio: "ignore" }).status, 0);
      const afterRollback = spawnSync("psql", ["--dbname", target.toString(), "-X", "--no-password",
        "-At", "-c", "SELECT id||':'||value FROM public.sample"], { encoding: "utf8" });
      assert.equal(afterRollback.stdout.trim(), `7:${restoredValue}`);
    } finally {
      if (created && /^replacement_test_[0-9a-f]{32}$/.test(scratch)) {
        await admin.query(`DROP DATABASE "${scratch}" WITH (FORCE)`);
      }
      admin.release();
      await rm(directory, { recursive: true, force: true });
    }
  });