import { strict as assert } from "node:assert";
import { test } from "node:test";
import { backupEnvironment, backupPrefix, backupRelativeName, isRetainedBackup,
  ORIGINAL_BACKUP_PREFIX, LEGACY_BACKUP_PREFIX } from "./backup-scope";

test("deployment marker, not NODE_ENV, selects production", () => {
  assert.equal(backupEnvironment({ NODE_ENV: "production" }), "development");
  assert.equal(backupEnvironment({ REPLIT_DEPLOYMENT: "1" }), "production");
  assert.equal(backupEnvironment({ REPLIT_DEPLOYMENT: "0" }), "development");
});

test("new and preserved backups are outside the old shared cleanup prefix", () => {
  for (const prefix of [backupPrefix("development"), backupPrefix("production"), LEGACY_BACKUP_PREFIX]) {
    assert.equal(prefix.startsWith(ORIGINAL_BACKUP_PREFIX), false);
  }
});

for (const environment of ["development", "production"] as const) {
  const own = backupPrefix(environment);
  const other = backupPrefix(environment === "production" ? "development" : "production");
  test(`${environment}: retention excludes other environment, legacy, recovery and arbitrary nested files`, () => {
    assert.equal(isRetainedBackup(`${own}backup-2026.sql.gz`, environment), true);
    for (const path of [
      `${other}backup-2026.sql.gz`,
      `${LEGACY_BACKUP_PREFIX}backup-2026.sql.gz`,
      "backups/backup-2026.sql.gz",
      `${own}recovery/recover-2026.sql.gz`,
      `${own}nested/backup-2026.sql.gz`,
    ]) assert.equal(isRetainedBackup(path, environment), false, path);
    const mixed = [
      ...Array.from({ length: 20 }, (_, i) => `${own}backup-${i}.sql.gz`),
      `${other}backup-2026.sql.gz`, `${own}recovery/recover-2026.sql.gz`,
      `${LEGACY_BACKUP_PREFIX}backup-2026.sql.gz`,
    ];
    const removed = mixed.filter(p => isRetainedBackup(p, environment)).slice(14);
    assert.equal(removed.length, 6);
    assert.ok(removed.every(p => p.startsWith(own) && !p.includes("recovery/")));
  });

  test(`${environment}: download keys are scoped, ZIP entries remain restore-compatible`, () => {
    assert.equal(backupRelativeName(`${own}backup-2026.sql.gz`, environment), "backup-2026.sql.gz");
    assert.equal(backupRelativeName(`${own}recovery/recover-2026.sql.gz`, environment), "recovery/recover-2026.sql.gz");
    assert.equal(backupRelativeName(`${LEGACY_BACKUP_PREFIX}recovery/dev-safety-old.sql.gz`, environment),
      "recovery/dev-safety-old.sql.gz");
    for (const path of [
      `${other}backup-2026.sql.gz`, `${own}../production/backup-2026.sql.gz`,
      `${own}nested/file.sql.gz`, `${own}file.zip`, `${own}a\\b.sql.gz`,
      "unrelated/file.sql.gz",
    ]) assert.throws(() => backupRelativeName(path, environment), /Invalid backup key/);
  });
}