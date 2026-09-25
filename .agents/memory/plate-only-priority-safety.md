---
name: Plate-only priority safety
description: CSV priority references, cross-environment identity checks and plate-only write boundaries.
---

CSV plate-push lists identify a resident cohort only, not priorities, plate inventories, readiness or gate permissions. Historical CSV NOW/LATER and bad-plate flags have no authority.

**Why:** The user requested a separate plate-only page for a supplied East/West list. Development and production resident IDs are not identity-equivalent: the supplied IDs matched different names or were missing in development, and development lacked most target-site links and vehicles.

**How to apply:** Verify durable identity rather than comparing forever against the old CSV name. No name-only fallback. Display only matched current records, with missing/mismatched counts separate. Never import production residents merely to make the development preview match or trust CSV account IDs.

Plate-only jobs must not create residents/accounts, alter PINs/NFC/policies, or mark a full resident sync successful. They must exclude simultaneous full sync and duplicate merges.

**Why:** A requested plate update is narrower than a full account synchronization, and overlapping jobs can invalidate ownership verification.

**How to apply:** Require explicit preview/confirmation, retain original failed-row/site scope for retries, and confirm additions by same-user remote readback.

Selecting residents for review must be distinct from permission to write plates. A matching name elsewhere alone is not sufficient reason to block an exclusively mapped account.

**Why:** Disabled checkboxes prevented staff from inspecting why their selected residents could not be pushed; broad same-name blocks also rejected otherwise separately mapped residents.

**How to apply:** Let staff review all selected rows, explain blocked reasons, and explicitly confirm only the ready subset. Keep strict account ownership and plate-collision checks at execution.