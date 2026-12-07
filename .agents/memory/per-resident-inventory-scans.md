---
name: Shared gate inventory per bulk run
description: Bulk syncs read each gate completely once per run and reuse that copy; the user approved this after first declining it.
---

A bulk sync reads each gate's complete user list, plus per-user credential details, once per run. Every resident in the run is checked against that copy, which is kept current with each account the run creates or updates.

The copy is thrown away and the gate re-read when:
- it is more than 60 minutes old,
- another sync has claimed an account the copy doesn't contain, or
- a creation in this run had an uncertain outcome.

Recovery after the console reports a duplicate always does a fresh read. Single-resident syncs never use the shared copy.

**Why:** On 2026-12-05 the user first declined a shared read, then approved it, because full per-resident scans took about 10 minutes per gate plus about 45 minutes of detail reads and made 82-person batches take days. The accepted tradeoff: an account added by hand in UniFi mid-run isn't seen until the copy is re-read.

**How to apply:** Never cache a partial read, and never use the copy for the read-back that confirms a resident's own account. Running gates in parallel and larger page sizes were discussed but not yet approved.
