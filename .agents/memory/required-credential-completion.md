---
name: Required credential completion
description: A green sync must not hide failed plates or other required credentials.
---

Required local credential failures must prevent a green “synced” result even when the user account and access policy succeeded. Policy verification alone is not complete resident synchronization.

**Why:** The user found a resident green on all consoles while West Gate still lacked two locally registered plates. Production logs confirmed rejected plate assignments were treated as non-fatal and followed by successful sync status. Other residents also had swallowed plate failures.

**How to apply:** Keep optional unsupported group warnings separate from required plate/PIN/NFC failures. A duplicate-plate response does not establish ownership: confirm the expected plate is assigned to this same user before treating it as already satisfied. Never move or delete someone else's credential to resolve a conflict. Preserve manual console corrections. Historical failure logs identify candidates for review, not proof their credentials remain missing today.

Vehicle EZ-TAG provisioning is explicitly excluded until the user authorizes its rollout. This is not permission to ignore ordinary NFC, PIN, plate, or access-policy failures.

**Why:** The user said EZ-TAG is not live and asked to exclude it so its errors do not block otherwise successful resident syncs.

**How to apply:** Retain stored tags and existing console credentials. Do not convert, validate, or send vehicle tags during sync or retry, and do not rewrite historical failures as successes. Re-enable only on an explicit request; successful sync while paused does not certify EZ-TAG readiness.

Reconciliation must confirm that all locally expected plates are active on the targeted user, not require the console to contain only those plates.

**Why:** Staff make manual console corrections that must not be erased by a retry. Sending an already-assigned plate again can reject a batch without establishing any duplicate ownership problem.

**How to apply:** Add missing credentials without deleting console-only credentials, then verify the full expected set. A rejected/ambiguous response cannot substitute for same-user read-back. A previously green historical result is not retroactively certified by publishing this fix.

A valid, exact-user `SUCCESS` response may omit the plate collection before initial plate assignment. Omission must not certify completeness, but it must not permanently prevent additive first-plate assignment either.

**Why:** A controlled live repair created a resident account, then stopped because UniFi omitted its plate collection. Requiring an explicit collection before any assignment prevented that resident from receiving the first plate.

**How to apply:** For omission only, permit bounded add-only attempts for the expected plates, followed by strict same-user active-plate read-back. Wrong-user, failed, null, and malformed responses still block. Never infer that omission means empty, delete manual extras, or accept an omitted final collection as verified.