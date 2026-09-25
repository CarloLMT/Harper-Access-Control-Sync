import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { createGunzip } from "node:zlib";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";
import { DatabaseClient, pool } from "@workspace/db";
import { createBackup, downloadBackup } from "./backup";
import { backupPrefix } from "./backup-scope";
import { BackupSequenceManifest } from "./duplicate-backup-manifest";

/**
 * A real isolated database rehearsal, never a restore into the application DB.
 * Only PostgreSQL processes connect to the scratch DB: no API/scheduler is started.
 * CREATE DATABASE privilege is deliberately required, rather than falling back
 * to an unsafe "validation" against the live application database.
 */
export async function createVerifiedMergeBackup(): Promise<{ reference: string; detail: string }> {
  const scratch = `duplicate_rehearsal_${randomUUID().replace(/-/g, "")}`;
  const source = process.env.DATABASE_URL;
  if (!source) throw new Error("Backup database connection is unavailable.");
  const exporter = await pool.connect();
  const manifest: Array<{ name: string; count: string; digest: string }> = [];
  let expectedSequences: string[] = [];
  let backup: Awaited<ReturnType<typeof createBackup>>;
  try {
    await exporter.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await exporter.query("SET LOCAL timezone='UTC'");
    const snapshot = await exporter.query("SELECT pg_export_snapshot() AS snapshot");
    const tables = await exporter.query(`SELECT table_name FROM information_schema.tables
      WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY table_name`);
    const sequences = await exporter.query(`SELECT c.relname AS name FROM pg_class c
      JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='S' ORDER BY c.relname`);
    expectedSequences = sequences.rows.map(r => String(r.name));
    if (expectedSequences.some(name => !/^[a-z_][a-z0-9_]*$/.test(name)))
      throw new Error("Backup sequence scope is outside supported identifiers.");
    for (const row of tables.rows) {
      const name = String(row.table_name);
      if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error("Backup scope contains an unsupported table identifier.");
      const result = await exporter.query(`SELECT count(*)::text AS count,
        md5(coalesce(string_agg(md5(to_jsonb(t)::text),'' ORDER BY to_jsonb(t)::text),'')) AS digest FROM public."${name}" t`);
      manifest.push({ name, ...result.rows[0] });
    }
    backup = await createBackup({ purpose: "recovery", snapshot: snapshot.rows[0].snapshot });
    await exporter.query("COMMIT");
  } catch {
    await exporter.query("ROLLBACK");
    throw new Error("Full snapshot-consistent private backup could not be created. No merge is authorized.");
  } finally { exporter.release(); }
  const reference = Buffer.from(`${backupPrefix()}${backup.name}`).toString("base64url");
  let created = false;
  try {
    await pool.query(`CREATE DATABASE "${scratch}" TEMPLATE template0`);
    created = true;
    const target = new URL(source); target.pathname = `/${scratch}`;
    const { stream } = await downloadBackup(reference);
    const sequenceManifest = new BackupSequenceManifest();
    const inspect = new Transform({
      transform(chunk, _encoding, callback) {
        try { sequenceManifest.feed(chunk.toString("utf8")); callback(null, chunk); }
        catch (error) { callback(error as Error); }
      },
      flush(callback) {
        try { sequenceManifest.finish(); callback(); }
        catch (error) { callback(error as Error); }
      },
    });
    const restore = spawn("psql", ["--no-password", "--set", "ON_ERROR_STOP=on", "--single-transaction", target.toString()],
      { stdio: ["pipe", "ignore", "pipe"] });
    restore.stderr.resume(); // Never expose restored secrets or SQL in errors.
    const exited = new Promise<void>((resolve, reject) => {
      restore.on("error", () => reject(new Error("Isolated restore process could not start.")));
      restore.on("close", code => code === 0 ? resolve() : reject(new Error("Isolated restore rehearsal failed.")));
    });
    await Promise.all([pipeline(stream, createGunzip(), inspect, restore.stdin), exited]);
    const check = new DatabaseClient({ connectionString: target.toString() });
    await check.connect();
    try {
      await check.query("SET timezone='UTC'");
      const result = await check.query(`SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE'`);
      const names = new Set(result.rows.map((r: { table_name: string }) => r.table_name));
      for (const name of ["residents", "credentials", "vehicles", "resident_access_policies", "resident_groups",
        "resident_unifi_accounts", "access_events", "activity_logs", "tenant_registrations", "tickets", "duplicate_documents"])
        if (!names.has(name)) throw new Error(`Backup scope incomplete: ${name}.`);
      const invalid = await check.query(`SELECT count(*)::int AS n FROM pg_constraint WHERE NOT convalidated`);
      if (invalid.rows[0].n) throw new Error("Restored backup has unvalidated constraints.");
      if (names.size !== manifest.length) throw new Error("Restored backup table scope differs from exported snapshot.");
      for (const table of manifest) {
        const restored = await check.query(`SELECT count(*)::text AS count,
          md5(coalesce(string_agg(md5(to_jsonb(t)::text),'' ORDER BY to_jsonb(t)::text),'')) AS digest FROM public."${table.name}" t`);
        if (restored.rows[0].count !== table.count || restored.rows[0].digest !== table.digest)
          throw new Error("Restored rows differ from the exported backup snapshot.");
      }
      const restoredSequences = await check.query(`SELECT c.relname AS name FROM pg_class c
        JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='S' ORDER BY c.relname`);
      if (JSON.stringify(restoredSequences.rows.map(r => r.name)) !== JSON.stringify(expectedSequences) ||
        sequenceManifest.sequences.size !== expectedSequences.length)
        throw new Error("Restored sequence scope differs from the exported backup.");
      for (const name of expectedSequences) {
        const expected = sequenceManifest.sequences.get(name);
        if (!expected) throw new Error("Backup omitted a required sequence state.");
        const state = await check.query(`SELECT last_value::text AS value,is_called FROM public."${name}"`);
        if (state.rows[0].value !== expected.lastValue || state.rows[0].is_called !== expected.isCalled)
          throw new Error("Restored sequence state differs from the private backup.");
      }
    } finally { await check.end(); }
    return { reference, detail: "Private persistent full database backup restored into an isolated database with no application jobs. Every public table's row count/content digest and every sequence state matches the exact backup." };
  } catch {
    throw new Error("Backup or isolated restore verification failed. A database role with CREATE DATABASE and working pg_dump/psql is required. No merge is authorized.");
  } finally {
    if (created) await pool.query(`DROP DATABASE "${scratch}" WITH (FORCE)`);
  }
}