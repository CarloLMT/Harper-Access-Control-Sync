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

Development browser replacement is now explicitly authorized as a product workflow:
the user wants to upload a downloaded production backup through the dev portal's
Restore button, replacing existing dev contents without a separate manual wipe.
This is not authorization to execute a real replacement during feature testing or
to enable replacement in production.

The portal should describe this as a normal “Restore from Backup” flow, not a
production-to-development import.

**Why:** The user explicitly requested environment-neutral restoration wording.
This is a presentation request, not permission to remove environment or identity guards.

**How to apply:** Keep headings, file selection, confirmations, and displayed job
messages neutral while preserving overwrite warnings and all backend restrictions.

**Why:** The requested workflow is replacement, not merging, and must be operable
by staff in the portal rather than through agent-run recovery scripts.

**How to apply:** Require an explicit destructive confirmation, a protected safety
copy, a disposable rehearsal, and atomic clear/restore checks. Treat old session
identities as invalid after replacement; a restored numeric user ID may belong to
a different person. Recovery status must remain readable independently of those
replaced account rows.

Pin recovery operations to an independently confirmed development cluster identity,
not just the database name or NODE_ENV. Preserve the database and public-schema
ownership/grants when clearing app objects.

**Why:** Environment labels alone do not establish the connected database target,
and removing the database or schema can also remove platform-managed permissions.

**How to apply:** Compare the workspace connection with an explicitly targeted
managed-development read before approval; refuse identity changes until independently
reconfirmed. Compare restored contents before app restart and verify that startup
cannot modify restored records.

Preview startup must remain free of automatic cleanup, enforcement, and controller
recovery jobs; running these in development requires a separately authorized action.

**Why:** Development credentials can reach live controllers. Previously, merely
restarting Preview to activate a fix could launch unrelated record changes and
access operations. Production background operation requirements are separate.

**How to apply:** Keep development startup side-effect-free when changing workers,
and do not assume a safe Preview restart also makes production restarts safe.

Recheck managed workflow state at each recovery step; a previous stop is not a
persistent maintenance lock.

**Why:** Both dev services were running again on the next recovery turn after
their stopped state had been verified. The trigger was not established.

**How to apply:** Verify and, if needed, stop dev services again before backup or
clearing, require no other dev database clients, and never assume cross-turn quiescence.

Capture the final backup and table checksums from one exported PostgreSQL snapshot,
and store recovery copies outside the normal pruned backup prefix.

**Why:** Counts from a separate snapshot can disagree with an otherwise valid dump;
routine retention must not delete the specifically approved recovery copy.

**How to apply:** Use a read-only repeatable-read transaction shared with pg_dump,
record the checksum algorithm in a manifest, and verify off-database copies by readback.

Standalone backup-library bundles must resolve external dependencies from the API
package and avoid the development logger's worker transport.

**Why:** A bundle under /tmp cannot locate package dependencies by normal relative
resolution; bundling the development Pino worker also fails outside its package
layout and can crash before finally cleanup runs.

**How to apply:** Provide the API node_modules path for externals, load only the
backup library with worker logging disabled (without changing database targets),
and journal the generated temporary database name before creating it for crash cleanup.

Recovery dependency loading must not assume the workspace root is the current
working directory. Use the owning workspace package's imports instead.

**Why:** The managed API starts in its artifact directory. Root-relative runtime
driver resolution failed before scratch rehearsal, despite passing isolated SQL
transaction tests. Generic error handling then hid the failed step.

**How to apply:** Test dependency initialization from a different working directory,
and retain the recovery stage plus safe error codes without logging SQL, connection
strings, or raw database errors.

Once destructive dev recovery is explicitly approved, clear and restore in the
same transaction, with data checks before commit and RESTRICT object removal.

**Why:** A failed restore should roll back the clearing too, rather than leave an
empty dev database. RESTRICT prevents unapproved dependent objects being removed.

**How to apply:** Lock approved tables, recheck identity/data, drop only the
approved tables/sequences/types, execute the pinned trusted dump, and verify
counts/checksums/sequence state before committing. Keep app restart separate.

Do not use physical column order as a backup compatibility requirement.

**Why:** Incremental migrations append columns, so a valid production-style table
can have a different physical order from the current ORM declaration. Plain
pg_dump names COPY columns explicitly and preserves their data mapping.

**How to apply:** Compare required column names independently of order while
retaining missing/unexpected-column checks. Exercise compatibility against
migrated schema metadata as well as newly created test tables.

Use PostgreSQL archive catalog selection to exclude destination-schema metadata,
not a regex over a complete SQL dump.

**Why:** Even ownership-neutral pg_dump output can recreate or comment on public.
Whole-dump text matching also mistakes SQL-looking resident data or comments for
executable schema statements. Both caused or risked rejecting valid backups.

**How to apply:** Preserve destination schema metadata while selecting application
objects; verify normalization with an actual dump/restore in a disposable database,
including literal SQL-looking values and differing source/destination schema ACLs.

Production-style upload rehearsals must cover source-role default privileges
(including WITH GRANT OPTION) and platform migration metadata, not just app tables.

**Why:** Synthetic application-only dumps passed while a real uploaded production
backup failed before rehearsal because it included both. Stripping source ACLs
does not mean copying platform bookkeeping into the application database.

**How to apply:** Test the provided backup through both disposable restores and
populated-target replacement. Permit platform metadata only in the initial
disposable source; restore only application objects to the destination.

Keep restore compatibility checks aligned with the application's required schema;
do not bypass unknown-column rejection to make a newer production backup restore.

**Why:** A valid production backup was rejected during rehearsal because the
restore allowlist had not followed a resident-schema change. Conversely, restoring
an older schema without fields the running app needs can leave Preview unusable.

**How to apply:** When adding required application columns, update restore
compatibility tests in the same change. Investigate schema mismatches in disposable
rehearsals before replacing development; preserve atomic replacement and checksum
verification.