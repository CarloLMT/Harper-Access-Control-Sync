---
name: Plate-only priority safety
description: CSV priority references, cross-environment identity checks and plate-only write boundaries.
---

CSV plate-push lists are immutable prioritization references, not authoritative plate inventories or remote-account identifiers. Use current database plates and verified per-site account ownership for writes; preserve each site row and its original priority.

**Why:** The user requested a separate plate-only page for a supplied East/West list. Development and production resident IDs are not identity-equivalent: the supplied IDs matched different names or were missing in development, and development lacked most target-site links and vehicles.

**How to apply:** Require ID plus identity consistency before enabling a row. Never resolve mismatches by silently trusting CSV account IDs or repointing ownership. An entirely blocked development list may correctly reflect different data, not a broken site resolver.

Plate-only jobs must not create residents/accounts, alter PINs/NFC/policies, or mark a full resident sync successful. They must exclude simultaneous full sync and duplicate merges.

**Why:** A requested plate update is narrower than a full account synchronization, and overlapping jobs can invalidate ownership verification.

**How to apply:** Require explicit preview/confirmation, retain original failed-row/site scope for retries, and confirm additions by same-user remote readback.