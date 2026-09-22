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