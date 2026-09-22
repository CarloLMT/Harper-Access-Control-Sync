---
name: Restore rehearsal safety
description: Safe scope and acceptance criteria for portal database recovery tests.
---

Run restore rehearsals against a uniquely named disposable database using backup-service functions only, without starting app schedulers or UniFi clients. Preserve the existing dev database.

**Why:** Separate dev and production databases do not isolate live UniFi credentials. A successful empty-database restore also does not prove that restoring over populated tables succeeds: a rehearsal exposed false success when SQL conflicts were ignored.

**How to apply:** Verify table counts against the backup, test explicit rejection of SQL conflicts, clean up only the database created by the rehearsal, and distinguish service-level verification from browser upload testing. Never use resident Delete/Bulk Delete to clear a restore-test database.

Do not interpret a request to fix restore error handling as permission to add automatic database deletion or replacement.

**Why:** The safety fix deliberately preserves conflict rejection; changing to overwrite semantics would introduce destructive behavior beyond that authorization.

**How to apply:** Obtain explicit agreement on replacement scope and recovery safeguards before implementing a restore that clears existing tables.

Pin recovery operations to an independently confirmed development cluster identity,
not just the database name or NODE_ENV. Preserve the database and public-schema
ownership/grants when clearing app objects.

**Why:** Environment labels alone do not establish the connected database target,
and removing the database or schema can also remove platform-managed permissions.

**How to apply:** Compare the workspace connection with an explicitly targeted
managed-development read before approval; refuse identity changes until independently
reconfirmed. Compare restored contents before app restart because startup cleanup
can modify restored records.