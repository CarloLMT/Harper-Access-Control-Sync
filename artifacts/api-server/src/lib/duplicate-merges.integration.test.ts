import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { DatabaseClient, pool } from "@workspace/db";
import { assertDuplicateDistinctIdentity, transferDuplicateLocalRows, transferDuplicateSyncReservations } from "./duplicate-local-transfer";
import { consumePlateApproval } from "./plate-push-approval";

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
    for (const table of ["residents", "credentials", "vehicles", "duplicate_documents", "duplicate_resident_locks", "duplicate_distinct_pairs",
      "sync_account_claims", "sync_creation_attempts"]) {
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

    const approval = { version: 1 as const, keys: ["east:1"], snapshot: "synthetic", expires: Date.now() + 60_000 };
    await db.query("INSERT INTO duplicate_documents(id,kind,actor_id,payload) VALUES('plate-test','plate_preview',7,$1)", [JSON.stringify(approval)]);
    await assert.rejects(consumePlateApproval(db, "plate-test", 8, approval), /Preview/);
    await assert.rejects(consumePlateApproval(db, "plate-test", 7, { ...approval, snapshot: "changed" }), /Preview/);
    await db.query("BEGIN");
    await consumePlateApproval(db, "plate-test", 7, approval);
    await db.query("ROLLBACK"); // lost/failed initial intent must not consume approval
    const otherWorker = new DatabaseClient({ connectionString: target.toString() });
    await otherWorker.connect();
    try {
      const raced = await Promise.allSettled([
        consumePlateApproval(db, "plate-test", 7, approval),
        consumePlateApproval(otherWorker, "plate-test", 7, approval),
      ]);
      assert.equal(raced.filter(r => r.status === "fulfilled").length, 1, "exactly one worker consumes approval");
    } finally { await otherWorker.end(); }
    await assert.rejects(consumePlateApproval(db, "plate-test", 7, approval), /Preview/);
    const expired = { ...approval, expires: Date.now() - 1 };
    await db.query("INSERT INTO duplicate_documents(id,kind,actor_id,payload) VALUES('plate-test','plate_preview',7,$1)", [JSON.stringify(expired)]);
    await assert.rejects(consumePlateApproval(db, "plate-test", 7, expired), /Preview/);
    await db.query("DELETE FROM duplicate_documents WHERE id='plate-test'");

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
      UPDATE residents SET unifi_user_id='synthetic-b' WHERE id=2;
      INSERT INTO sync_account_claims(site_id,unifi_user_id,resident_id) VALUES
      (1,'synthetic-a',2),(2,'synthetic-b',2),(99,'archived-unrelated',99);
      INSERT INTO sync_creation_attempts(site_id,resident_id,fingerprint,identity_keys,state,unifi_user_id) VALUES
      (1,1,'original-primary',ARRAY['primary-key'],'confirmed','synthetic-a'),
      (1,2,'original-secondary',ARRAY['secondary-key'],'confirmed','synthetic-a'),
      (2,2,'original-secondary-site2',ARRAY['secondary-key'],'pending','synthetic-b'),
      (99,99,'archived-unrelated',ARRAY['unrelated-key'],'unknown',NULL);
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
        "activity_logs", "duplicate_documents", "duplicate_resident_locks", "sync_account_claims", "sync_creation_attempts"])
        output.push((await db!.query(`SELECT to_jsonb(t) AS row FROM "${table}" t ORDER BY to_jsonb(t)::text`)).rows);
      return output;
    };
    const initial = await snapshot();
    await db.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
    await db.query("INSERT INTO residents(id,first_name,last_name) VALUES(3,'Different','Person')");
    await db.query("INSERT INTO duplicate_distinct_pairs(resident_low,resident_high,actor_id,reason,batch_id) VALUES(2,3,7,'Reviewed distinct identities','synthetic')");
    await transferDuplicateLocalRows(db, input);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM duplicate_distinct_pairs WHERE resident_low=1 AND resident_high=3")).rows[0].n, 1);
    await db.query("ROLLBACK");
    await db.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
    await db.query("INSERT INTO duplicate_distinct_pairs(resident_low,resident_high,actor_id,reason,batch_id) VALUES(1,2,7,'Different people','synthetic')");
    await assert.rejects(transferDuplicateLocalRows(db, input), /Different-person/);
    await db.query("ROLLBACK");
    await db.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
    await db.query("INSERT INTO residents(id,first_name,last_name) VALUES(3,'Different','Owner')");
    await db.query("INSERT INTO vehicles(resident_id,license_plate) VALUES(3,'TEST1')");
    await assert.rejects(transferDuplicateLocalRows(db, input), /LOCAL_CREDENTIAL_COLLISION/);
    await db.query("ROLLBACK");
    // Unrelated owners (including archive tombstones) cannot be overridden by
    // a reviewed merge whose authorized resident set excludes them.
    await db.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
    await db.query("UPDATE sync_account_claims SET resident_id=99 WHERE site_id=1");
    await assert.rejects(transferDuplicateSyncReservations(db, 1, [1, 2], input.targets), /IDENTITY_REVIEW_REQUIRED/);
    await db.query("ROLLBACK");
    assert.deepEqual(await snapshot(), initial);
    await db.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
    await db.query("UPDATE sync_creation_attempts SET unifi_user_id=NULL,state='unknown' WHERE resident_id=2 AND site_id=2");
    await assert.rejects(transferDuplicateSyncReservations(db, 1, [1, 2], input.targets), /IDENTITY_REVIEW_REQUIRED/);
    await db.query("ROLLBACK");
    assert.deepEqual(await snapshot(), initial);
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
    assert.equal(residents[1].unifi_user_id, null, "verified legacy secondary link no longer conflicts with the survivor");
    assert.deepEqual((await db.query("SELECT resident_id FROM sync_account_claims WHERE site_id IN (1,2) ORDER BY site_id")).rows,
      [{ resident_id: 1 }, { resident_id: 1 }]);
    assert.deepEqual((await db.query("SELECT resident_id,site_id,fingerprint,state FROM sync_creation_attempts WHERE site_id IN (1,2) ORDER BY site_id,resident_id")).rows, [
      { resident_id: 1, site_id: 1, fingerprint: "original-primary", state: "confirmed" },
      { resident_id: 2, site_id: 1, fingerprint: "original-secondary", state: "confirmed" },
      { resident_id: 2, site_id: 2, fingerprint: "original-secondary-site2", state: "confirmed" },
    ], "journal provenance survives resident/site PK collisions without deletion or reparenting");
    assert.equal((await db.query("SELECT resident_id FROM sync_account_claims WHERE site_id=99")).rows[0].resident_id, 99);
    assert.equal((await db.query("SELECT state FROM sync_creation_attempts WHERE site_id=99")).rows[0].state, "unknown");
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
    // A later reviewed merge carries earlier journal provenance forward via
    // archived merged_into ancestry, without reparenting the old attempt rows.
    await db.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
    await db.query("INSERT INTO residents(id,first_name,last_name,email) VALUES(3,'Synthetic','Survivor','survivor@example.invalid')");
    await transferDuplicateSyncReservations(db, 3, [1, 3], input.targets);
    assert.deepEqual((await db.query("SELECT resident_id FROM sync_account_claims WHERE site_id IN (1,2) ORDER BY site_id")).rows,
      [{ resident_id: 3 }, { resident_id: 3 }]);
    assert.equal((await db.query("SELECT resident_id FROM sync_creation_attempts WHERE fingerprint='original-secondary'")).rows[0].resident_id, 2);
    await db.query("ROLLBACK");
    await db.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
    await db.query("INSERT INTO residents(id,first_name,last_name) VALUES(3,'Synthetic','Survivor')");
    await db.query("INSERT INTO duplicate_distinct_pairs(resident_low,resident_high,actor_id,reason,batch_id) VALUES(2,3,7,'Earlier source differs','synthetic')");
    await assert.rejects(assertDuplicateDistinctIdentity(db, [1, 3]), /Different-person/);
    await db.query("DELETE FROM duplicate_distinct_pairs WHERE resident_low=2 AND resident_high=3");
    await db.query("INSERT INTO sync_creation_attempts(site_id,resident_id,fingerprint,identity_keys,state) VALUES(88,2,'ancestral-unknown',ARRAY['unknown'],'unknown')");
    await assert.rejects(transferDuplicateSyncReservations(db, 3, [1, 3], input.targets), /IDENTITY_REVIEW_REQUIRED/);
    await db.query("ROLLBACK");
    await assert.rejects(db.query("DELETE FROM residents WHERE id=1"), /foreign key/);
    assert.deepEqual(await sourceDigest(), original, "original development data must remain unchanged");
  } finally {
    if (db) await db.end();
    if (created) await admin.query(`DROP DATABASE "${scratch}" WITH (FORCE)`);
    admin.release();
    await pool.end();
  }
});