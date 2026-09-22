# Development recovery procedure

## Authorization boundary

Step 1 is preparation only. Do not stop workflows, delete database objects,
create a final recovery backup, or execute a restore until those steps are authorized.
There is intentionally no wipe command in the recovery script.

## Target confirmation (2026-09-22)

Replit's database tool, explicitly selecting `environment: development`, returned
the same PostgreSQL cluster system identifier, database name, and database OID as
the workspace connection used by the standalone script. The application uses that
same `DATABASE_URL`. Connection strings and credentials were not printed.

The script pins that identity, not merely a database name or `NODE_ENV` label.
If the database is reprovisioned or identity checks fail, stop and independently
reconfirm the development target before changing the pinned identity.
No production connection is needed for this procedure.

## Standalone commands

From the project root, read-only:

```sh
NODE_ENV=development node artifacts/api-server/scripts/dev-recovery.cjs inspect
```

Only after separate wipe/restore approval, stopped dev services, a verified trusted
backup, and an empty target:

```sh
NODE_ENV=development node artifacts/api-server/scripts/dev-recovery.cjs restore /absolute/path/to/verified-backup.sql.gz --dev-stopped-and-restore-approved
```

Do not run the second command during preparation. Extract the single `.sql.gz`
from an individual backup ZIP beforehand; do not use a multi-backup ZIP.
The script needs only Node, PostgreSQL client tools, and the existing database
connection. It imports no app modules, starts no jobs, and calls no UniFi services.
It refuses a mismatched target, production runtime, nonempty target, or other
connected database clients. The confirmation flag is an operator acknowledgment,
not a mechanism that stops services. Keep workflows stopped to prevent races.

It fully decompresses gzip before executing SQL, uses a private temporary file,
and runs psql with ON_ERROR_STOP and a single transaction. Only use a trusted
pg_dump backup: arbitrary SQL can override transaction behavior or execute commands.
Temporary SQL is removed afterward. A completed SQL restore is not permission to
restart the app; verify the restored data first.

## Exact current clearing scope

Read-only catalog inspection and a schema-only pg_dump agree that all current
application objects are in `public`:

- 22 tables (listed below), including staff users and operational history.
- 17 sequences, including one not marked owned by a table column.
- 14 enum types.
- 28 primary/unique constraints, 19 foreign-key constraints, 12 explicit indexes,
  and 16 column defaults. Table removal removes the associated indexes,
  constraints, defaults, and row types.
- No custom routines, extra application schemas, or large objects.
- Only the standard `plpgsql` extension.

Tables:
access_events, access_policies, activity_logs, console_verification_results,
console_verification_runs, credentials, groups, pool_access_persons,
pool_registrations, pull_cursors, resident_access_policies, resident_groups,
resident_unifi_accounts, residents, sync_batch_members, sync_batches,
sync_sessions, tenant_registrations, tickets, unifi_sites, users, vehicles.

Enum types:
activity_action, activity_entity_type, activity_status,
console_verification_resident_status, console_verification_run_status,
credential_type, policy_location, resident_role, resident_source, sync_status,
ticket_category, ticket_priority, ticket_status, user_role.

The later approved clearing procedure should remove these application tables,
all remaining application sequences, and enum types while preserving the database
itself, roles, the public schema and its grants/ownership, system catalogs, and
plpgsql. Do not drop/recreate the database or blindly reset the entire schema.
DELETE/TRUNCATE alone is insufficient because the backup recreates definitions.

This is the current scope, not an immutable authorization list. Reinspect after
pausing dev and compare with the exact final backup before approval. Abort on
unexpected objects or dependencies rather than broadening deletion automatically.

## Subsequent recovery checkpoints

1. Finish in-flight dev jobs; stop dev API and frontend workflows.
2. Produce a final standalone backup with no app jobs running; retain an off-database
   recovery copy and user-downloadable copy. Record all-table counts/checksums.
3. Rehearse that exact backup in a disposable database and compare contents.
4. Obtain explicit user approval for the verified development clearing scope.
5. Reconfirm identity, clear only approved objects, then run standalone restore.
6. Compare all restored tables and sequence state with the backup.
7. Restart only after verification, then check login and representative records.

App startup runs not only scheduled jobs but also cleanup/normalization routines.
Therefore compare database contents BEFORE restart. Do not manually sync UniFi
as part of the recovery test. Keep dev stopped after any failure.

## Verification performed during preparation

- Syntax check passed.
- Read-only inspection matched the independently confirmed dev identity.
- A restore invocation against the populated database was rejected before opening
  a backup or executing restore SQL.
- Actual clearing and restoration are deliberately not tested in this step.