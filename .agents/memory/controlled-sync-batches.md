---
name: Sync batches removed
description: The user removed sync batches; do not reintroduce batch membership or batch-based selection rules.
---

Sync batches are gone. Selected syncs, Sync All, East Gate catch-up and retries no longer create batches, check batch membership, or refuse mixed selections. The UI has no batch filter or batch badge.

**Why:** On 2026-12-12 the user said "remove the batches entirely. it is preventing me from trying to sync". The rule against mixed-batch selections returned 409 errors and blocked their syncs.

**How to apply:** Never gate a sync on batch membership. The old batch tables and rows remain in the database as unused history; they were not dropped. Use sync sessions and per-site sync status to retry failures.
