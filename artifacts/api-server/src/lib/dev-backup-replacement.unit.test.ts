import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import AdmZip from "adm-zip";
import { tmpdir } from "node:os";
import { __devBackupReplacementTest as subject } from "./dev-backup-replacement";

const dump = Buffer.from("--\n-- PostgreSQL database dump\n--\nCREATE TABLE public.example (id integer);\n");

const migratedResidentColumns = [
  "id", "first_name", "last_name", "unit_number", "address", "email", "phone",
  "role", "notes", "unifi_user_id", "sync_status", "sync_error", "synced_at",
  "created_at", "updated_at", "source", "sec_first_name", "sec_last_name",
  "sec_address", "sec_email", "sec_phone", "archived_at", "self_registered",
  "resident_type", "lease_expires_at", "has_pending_changes",
];

test("accepts residents and vehicles with columns appended by schema migrations", () => {
  assert.doesNotThrow(() => subject.validateTableColumns("residents", migratedResidentColumns));
  assert.doesNotThrow(() => subject.validateTableColumns("residents", [...migratedResidentColumns].reverse()));
  assert.doesNotThrow(() => subject.validateTableColumns("vehicles", [
    "id", "resident_id", "license_plate", "state", "make", "model", "color",
    "is_primary", "created_at", "year", "rfid_tag", "toll_tag_number", "nfc_card",
  ]));
});

test("still rejects missing and unexpected columns with useful details", () => {
  assert.throws(() => subject.validateTableColumns("residents",
    migratedResidentColumns.filter((name) => name !== "lease_expires_at")),
  /missing columns: lease_expires_at/);
  assert.throws(() => subject.validateTableColumns("residents",
    [...migratedResidentColumns, "unknown_field"]), /unexpected columns: unknown_field/);
});

test("scratch database client resolves independently of the workflow working directory", () => {
  const originalDirectory = process.cwd();
  try {
    process.chdir(tmpdir());
    // Construct only: no connection, credentials, or database operations.
    const client = subject.createScratchClient("postgresql://example:example@127.0.0.1:1/unused");
    assert.equal(typeof client.connect, "function");
    assert.equal(typeof client.end, "function");
  } finally {
    process.chdir(originalDirectory);
  }
});

test("accepts a complete plain pg_dump gzip and exact one-file ZIP", async () => {
  const gzip = gzipSync(dump);
  assert.deepEqual(await subject.extractSql(gzip, "safe.sql.gz"), dump);
  const zip = new AdmZip();
  zip.addFile("safe.sql.gz", gzip);
  assert.deepEqual(await subject.extractSql(zip.toBuffer(), "safe.zip"), dump);
});

test("rejects corruption, extra ZIP entries, and executable psql meta commands", async () => {
  await assert.rejects(subject.extractSql(Buffer.from("not gzip"), "bad.sql.gz"), /damaged/);
  const zip = new AdmZip();
  zip.addFile("safe.sql.gz", gzipSync(dump));
  zip.addFile("extra.txt", Buffer.from("unexpected"));
  await assert.rejects(subject.extractSql(zip.toBuffer(), "bad.zip"), /exactly one/);
  const unsafe = gzipSync(Buffer.from("-- PostgreSQL database dump\n\\! id\n"));
  await assert.rejects(subject.extractSql(unsafe, "unsafe.sql.gz"), /trusted plain pg_dump/);
});

test("builds one ordered replacement script with injected scratch-only guard", () => {
  const state = {
    tables: [{ schema: "public", table: "example", count: 0, sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855" }],
    sequences: [{ schema: "public", sequence: "example_id_seq", last_value: "1", is_called: false }],
  };
  const sql = subject.buildReplacementTransaction({
    liveInventory: {
      schemas: ["public"],
      relations: [
        { schema: "public", name: "example", kind: "r" },
        { schema: "public", name: "example_id_seq", kind: "S" },
      ],
      enums: [],
      otherTypes: 0,
      routines: 0,
      extensions: ["plpgsql"],
      largeObjects: 0,
    },
    liveState: state,
    restoredState: state,
    normalizedSql: "CREATE TABLE public.example (id integer);",
    identityGuard: "SELECT current_database(); -- scratch guard",
  });
  assert.ok(sql.indexOf("LOCK TABLE") < sql.indexOf("DROP TABLE"));
  assert.ok(sql.indexOf("DROP TABLE") < sql.indexOf("CREATE TABLE"));
  assert.equal(sql.match(/scratch guard/g)?.length, 2);
  assert.doesNotMatch(sql, /7637277438588342294|heliumdb/);
  assert.match(sql, /Restored table verification failed/);
  assert.match(sql, /Restored sequence verification failed/);
});

test("removes only complete pg_dump owner and ACL statements for absent source roles", () => {
  const sql = Buffer.from(`-- PostgreSQL database dump
ALTER TABLE public.example OWNER TO prod_owner;
ALTER SEQUENCE public.example_id_seq OWNER TO "prod-owner";
ALTER TYPE public.example_kind OWNER TO prod_owner;
ALTER SCHEMA public OWNER TO prod_owner;
GRANT SELECT ON TABLE public.example TO prod_reader;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
ALTER SEQUENCE public.example_id_seq OWNED BY public.example.id;
`);
  const normalized = subject.normalizePgDumpOwnership(sql).toString();
  assert.doesNotMatch(normalized, /prod_owner|prod-owner|prod_reader/);
  assert.doesNotMatch(normalized, /REVOKE ALL/);
  assert.match(normalized, /ALTER SEQUENCE public\.example_id_seq OWNED BY public\.example\.id;/);
});

test("never rewrites COPY payload lines that resemble ownership SQL", () => {
  const payload = `COPY public.example (value) FROM stdin;
ALTER TABLE public.example OWNER TO missing_role;
GRANT SELECT ON TABLE public.example TO missing_role;
\\.
ALTER TABLE public.example OWNER TO missing_role;
ALTER SEQUENCE public.example_id_seq OWNED BY public.example.id;
`;
  const normalized = subject.normalizePgDumpOwnership(Buffer.from(payload)).toString();
  assert.match(normalized, /COPY public\.example[\s\S]*ALTER TABLE public\.example OWNER TO missing_role;[\s\S]*GRANT SELECT[\s\S]*\\\./);
  assert.equal(normalized.match(/ALTER TABLE public\.example OWNER TO missing_role;/g)?.length, 1);
  assert.match(normalized, /OWNED BY public\.example\.id/);
});

test("fails closed on unsupported multiline role or ACL syntax", () => {
  assert.throws(() => subject.normalizePgDumpOwnership(Buffer.from(
    "GRANT SELECT ON TABLE public.example\nTO prod_reader;\n",
  )), /unsupported multiline/);
  assert.throws(() => subject.normalizePgDumpOwnership(Buffer.from(
    "ALTER FUNCTION public.example() OWNER TO prod_owner;\n",
  )), /unsupported multiline/);
});