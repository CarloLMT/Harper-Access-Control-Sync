import assert from "node:assert/strict";
import test from "node:test";
import { PgDialect } from "drizzle-orm/pg-core";
import { residentSearchCondition } from "./resident-search";

test("resident list search includes both emails with a trimmed, case-insensitive partial match", () => {
  const dialect = new PgDialect();
  const condition = residentSearchCondition("  ExAmPlE.CoM  ");
  assert.ok(condition);
  const query = dialect.sqlToQuery(condition);
  const emailFields = ["email", "sec_email"] as const;
  for (const field of emailFields) {
    // Both fields must be OR alternatives in the actual SQL predicate.
    const match = query.sql.match(new RegExp(`"residents"\\."${field}" ilike \\$(\\d+)`));
    assert.ok(match, `${field} must participate in case-insensitive matching`);
    const pattern = query.params[Number(match[1]) - 1];
    assert.equal(pattern, "%ExAmPlE.CoM%");
    const synthetic = [
      { email: "alice@EXAMPLE.COM", sec_email: null },
      { email: "alice@other.net", sec_email: "Bob@Example.com" },
      { email: "unrelated@other.net", sec_email: "different@other.net" },
    ];
    const needle = (pattern as string).slice(1, -1).toLowerCase();
    assert.deepEqual(
      synthetic.map((resident) => resident[field]?.toLowerCase().includes(needle) ?? false),
      field === "email" ? [true, false, false] : [false, true, false],
    );
  }
  assert.match(query.sql, /"residents"\."first_name" ilike/);
  assert.match(query.sql, /"residents"\."last_name" ilike/);
  assert.match(query.sql, /"residents"\."email" ilike .* or .*"residents"\."sec_email" ilike/);
  assert.match(query.sql, /vehicles\.license_plate ilike/);
  assert.equal(residentSearchCondition(" \t "), undefined);
});

test("numeric resident ID search includes an exact ID alternative without excluding email/name matches", () => {
  const dialect = new PgDialect();
  for (const id of [416, 3544]) {
    const query = dialect.sqlToQuery(residentSearchCondition(String(id))!);
    assert.match(query.sql, /"residents"\."id" = \$(\d+)/);
    assert.ok(query.params.includes(id));
    assert.match(query.sql, /"residents"\."email" ilike/);
    assert.match(query.sql, /"residents"\."sec_email" ilike/);
  }
  assert.doesNotMatch(dialect.sqlToQuery(residentSearchCondition("not an id")!).sql, /"residents"\."id" =/);
});