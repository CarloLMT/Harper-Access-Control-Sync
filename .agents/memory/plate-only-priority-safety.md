---
name: Plate-only priority safety
description: CSV priority references, cross-environment identity checks and plate-only write boundaries.
---

CSV plate-push lists identify a resident cohort only, not priorities, plate inventories, readiness or gate permissions. All 2,071 distinct source identities were verified by ID plus normalized name in a read-only production query. The private server manifest now retains only ID plus exact created_at identity witness. Runtime uses current names, plates and per-site accounts; historical CSV NOW/LATER and bad-plate flags have no authority.

**Why:** The user requested a separate plate-only page for a supplied East/West list. Development and production resident IDs are not identity-equivalent: the supplied IDs matched different names or were missing in development, and development lacked most target-site links and vehicles.

**How to apply:** Require ID plus exact creation timestamp (microseconds preserved) for membership, not an eternal reference-name comparison. No name-only fallback. Display only matched current records, once per selected gate, with missing/mismatched counts separate. Reconciliation at implementation: production 2,071 matched, zero missing/unresolved; development 42 matched, 289 missing, 1,740 mismatched. Never import production residents or trust CSV account IDs.

Plate-only jobs must not create residents/accounts, alter PINs/NFC/policies, or mark a full resident sync successful. They must exclude simultaneous full sync and duplicate merges.

**Why:** A requested plate update is narrower than a full account synchronization, and overlapping jobs can invalidate ownership verification.

**How to apply:** Require explicit preview/confirmation, retain original failed-row/site scope for retries, and confirm additions by same-user remote readback.