import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { DatabaseClient, pool } from "@workspace/db";
import { transferDuplicateLocalRows } from "./duplicate-local-transfer";

// Independently confirmed through the DEVELOPMENT database tool. Never run on
// a production or unrecognized cluster; no API, scheduler or controller imports.
const expectedIdentity = { system: "7637277438588342294", database: "heliumdb", oid: "16384" };
test("actual schema: local union/archive commit, durable metadata and rollback", {
  skip: process.env.DUPLICATE_SCRATCH_TEST !== "1",
}, async () => {
  const source = process.env.DATABASE_URL!;
  const admin = await pool.connect();
  const scratch = `duplicate_sql_test_${randomUUID().replaceAll("-", "")}`;
  const target = new URL(source); target.pathname = `/${scratch}`;
  let created = false;
  let db: InstanceType<typeof DatabaseClient> | undefined;
  const sourceDigest = async () => {
    const output = [];
    for (const table of ["residents", "credentials", "vehicles", "duplicate_documents", "duplicate_resident_locks", "duplicate_distinct_pairs"]) {
      const result = await admin.query(`SELECT count(*)::text AS count,
        md5(coalesce(string_agg(md5(to_jsonb(t)::text),'' ORDER BY to_jsonb(t)::text),'')) AS digest FROM public."${table}" t`);
      output.push({ table, ...result.rows[0] });
    }
    return output;
  };
  try {
    const identity = await admin.query(`SELECT (SELECT system_identifier::text FROM pg_control_system()) AS system,
      current_database() AS database, (SELECT oid::text FROM pg_database WHERE datname=current_database()) AS oid`);
    assert.deepEqual(identity.rows[0], expectedIdentity, "refusing an unpinned database cluster");
    const original = await sourceDigest();
    const schema = spawnSync("pg_dump", ["--schema-only", "--no-owner", "--no-acl", source], { maxBuffer: 8_000_000 });
    assert.equal(schema.status, 0, "read-only source schema export failed");
    await admin.query(`CREATE DATABASE "${scratch}" TEMPLATE template0`);
    created = true;
    db = new DatabaseClient({ connectionString: target.toString() });
    await db.connect();
    assert.equal((await db.query("SELECT current_database() AS name")).rows[0].name, scratch);
    const restore = spawnSync("psql", ["-X", "--no-password", "--set", "ON_ERROR_STOP=on", "--single-transaction", target.toString()],
      { input: schema.stdout, maxBuffer: 8_000_000 });
    assert.equal(restore.status, 0, `actual application schema restore failed: ${restore.stderr.toString().split("\n").filter(line => line.includes("ERROR:")).join("; ")}`);
    const columns = await db.query(`SELECT column_name FROM information_schema.columns
      WHERE table_schema='public' AND table_name='residents' AND column_name='merged_into'`);
    assert.equal(columns.rows.length, 1);
    for (const name of ["duplicate_documents", "duplicate_distinct_pairs", "duplicate_resident_locks"])
      assert.equal((await db.query("SELECT to_regclass($1) AS name", [`public.${name}`])).rows[0].name, name);

    await db.query(`INSERT INTO residents(id,first_name,last_name,email,phone) VALUES
      (1,'Synthetic','Resident','retained@example.invalid',NULL),
      (2,'Synthetic','Resident','alternative@example.invalid','5550100');
      INSERT INTO credentials(resident_id,type,pin_value,nfc_token) VALUES(1,'pin','1234',NULL),(2,'nfc',NULL,'SYNTHETIC-NFC');
      INSERT INTO vehicles(resident_id,license_plate,rfid_tag,toll_tag_number,nfc_card) VALUES
      (1,'TEST-1',NULL,NULL,NULL),(2,'TEST-2','stored-ez','stored-toll','stored-nfc');
      INSERT INTO access_policies(id,name,location) VALUES(1,'Synthetic A','all_access'),(2,'Synthetic B','pool_gate');
      INSERT INTO resident_access_policies(resident_id,policy_id) VALUES(1,1),(2,2);
      INSERT INTO unifi_sites(id,name,slug,host,token_env_key) VALUES
      (1,'Synthetic A','synthetic-a','invalid.invalid','UNCONFIGURED_TEST_ONLY'),
      (2,'Synthetic B','synthetic-b','invalid.invalid','UNCONFIGURED_TEST_ONLY');
      INSERT INTO resident_unifi_accounts(resident_id,site_id,unifi_user_id) VALUES
      (1,1,'synthetic-a'),(2,1,'synthetic-a'),(2,2,'synthetic-b');
      INSERT INTO activity_logs(entity_type,entity_id,entity_name,action) VALUES('resident',2,'Synthetic Resident','created');
      INSERT INTO duplicate_documents(id,kind,actor_id,payload) VALUES('synthetic-op','operation',7,'{"status":"running"}');
      INSERT INTO duplicate_resident_locks(resident_id,operation_id) VALUES(1,'synthetic-op'),(2,'synthetic-op');
      INSERT INTO duplicate_distinct_pairs(resident_low,resident_high,actor_id,reason,batch_id)
      VALUES(1,2,7,'schema-only fixture; removed before transfer','synthetic-batch')`);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM duplicate_distinct_pairs")).rows[0].n, 1);
    await db.query("DELETE FROM duplicate_distinct_pairs");
    const tables = { residents: (await db.query("SELECT * FROM residents ORDER BY id")).rows };
    const input = { id: "synthetic-op", actor: 7, primary: 1, ids: [1, 2], tables,
      targets: [{ site: { id: 1 }, remoteUserId: "synthetic-a" }, { site: { id: 2 }, remoteUserId: "synthetic-b" }],
      fieldFills: { email: "must-not-overwrite@example.invalid", phone: "5550100" } };
    const snapshot = async () => {
      const output = [];
      for (const table of ["residents", "credentials", "vehicles", "resident_access_policies", "resident_unifi_accounts",
        "activity_logs", "duplicate_documents", "duplicate_resident_locks"])
        output.push((await db!.query(`SELECT to_jsonb(t) AS row FROM "${table}" t ORDER BY to_jsonb(t)::text`)).rows);
      return output;
    };
    const initial = await snapshot();
    // Execute the exact production transfer helper, then a real SQL FK error.
    await db.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
    await transferDuplicateLocalRows(db, input);
    await assert.rejects(db.query("UPDATE residents SET merged_into=999999 WHERE id=2"), /foreign key/);
    await db.query("ROLLBACK");
    assert.deepEqual(await snapshot(), initial, "failed transaction must retain every source row and durable lock");

    await db.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
    await db.query("SELECT id FROM residents WHERE id=ANY($1::int[]) ORDER BY id FOR UPDATE", [[1, 2]]);
    await transferDuplicateLocalRows(db, input);
    await db.query(`UPDATE duplicate_documents SET payload='{"status":"completed"}' WHERE id='synthetic-op'`);
    await db.query("DELETE FROM duplicate_resident_locks WHERE operation_id='synthetic-op'");
    await db.query("COMMIT");
    const residents = (await db.query("SELECT * FROM residents ORDER BY id")).rows;
    assert.equal(residents.length, 2, "no hard deletion");
    assert.equal(residents[0].archived_at, null);
    assert.equal(residents[0].email, "retained@example.invalid");
    assert.equal(residents[0].phone, "5550100");
    assert.equal(residents[1].merged_into, 1);
    assert.ok(residents[1].archived_at);
    for (const table of ["credentials", "vehicles", "resident_access_policies"])
      assert.deepEqual((await db.query(`SELECT resident_id FROM "${table}" ORDER BY id`)).rows, [{ resident_id: 1 }, { resident_id: 1 }]);
    assert.deepEqual((await db.query("SELECT rfid_tag,toll_tag_number,nfc_card FROM vehicles WHERE license_plate='TEST-2'")).rows[0],
      { rfid_tag: "stored-ez", toll_tag_number: "stored-toll", nfc_card: "stored-nfc" });
    assert.deepEqual((await db.query("SELECT site_id,unifi_user_id FROM resident_unifi_accounts WHERE resident_id=1 ORDER BY site_id")).rows,
      [{ site_id: 1, unifi_user_id: "synthetic-a" }, { site_id: 2, unifi_user_id: "synthetic-b" }]);
    assert.equal((await db.query("SELECT unifi_user_id FROM resident_unifi_accounts WHERE resident_id=2")).rows[0].unifi_user_id, null);
    assert.equal((await db.query("SELECT entity_id FROM activity_logs WHERE action='created'")).rows[0].entity_id, 2);
    assert.equal((await db.query("SELECT payload->>'status' AS status FROM duplicate_documents")).rows[0].status, "completed");
    assert.equal((await db.query("SELECT count(*)::int AS n FROM duplicate_resident_locks")).rows[0].n, 0);
    await assert.rejects(db.query("DELETE FROM residents WHERE id=1"), /foreign key/);
    assert.deepEqual(await sourceDigest(), original, "original development data must remain unchanged");
  } finally {
    if (db) await db.end();
    if (created) await admin.query(`DROP DATABASE "${scratch}" WITH (FORCE)`);
    admin.release();
    await pool.end();
  }
});