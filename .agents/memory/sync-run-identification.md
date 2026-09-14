---
name: Sync-run identification
description: How completed bulk-sync failure sets remain identifiable after residents are retried.
---

Assign a stable, human-readable run identifier to a completed bulk-sync failure set and derive its membership from the immutable activity-log interval, not current resident sync status.

**Why:** Current status changes after a retry, so it cannot reliably answer which residents failed during an earlier run. The original activity records preserve that history.

**How to apply:** When reconstructing a historical run, use its verified start and finish boundaries, deduplicate residents for display, and retain the raw failed-attempt count separately. Keep the identifier visible in the Sync Center.