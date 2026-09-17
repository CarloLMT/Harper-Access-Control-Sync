---
name: Required credential completion
description: A green sync must not hide failed plates or other required credentials.
---

Required local credential failures must prevent a green “synced” result even when the user account and access policy succeeded. Policy verification alone is not complete resident synchronization.

**Why:** The user found a resident green on all consoles while West Gate still lacked two locally registered plates. Production logs confirmed rejected plate assignments were treated as non-fatal and followed by successful sync status. Other residents also had swallowed plate failures.

**How to apply:** Keep optional unsupported group warnings separate from required plate/PIN/NFC failures. A duplicate-plate response does not establish ownership: confirm the expected plate is assigned to this same user before treating it as already satisfied. Never move or delete someone else's credential to resolve a conflict. Preserve manual console corrections. Historical failure logs identify candidates for review, not proof their credentials remain missing today.