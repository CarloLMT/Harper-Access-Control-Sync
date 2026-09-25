---
name: Duplicate merge safety boundaries
description: Why gate merges need explicit capability blockers and recoverable remote operations.
---

Do not relax a duplicate merge blocker to make an uploaded group appear mergeable. In particular, a local resident-to-UniFi mapping does not prove a writable Resident ID field exists on the controller, and multiple PINs or remote accounts cannot be silently discarded.

**Why:** The user requires preserving all credentials and archiving only after confirmed gate updates. Existing gate capabilities do not establish lossless support for every credential category.

**How to apply:** Verify controller capabilities explicitly; show unsupported transfers and identity conflicts for review. Never substitute local status for remote confirmation.

Treat a partially completed remote merge as recovery work, not a transaction that PostgreSQL can undo.

**Why:** A database rollback cannot reverse UniFi writes, and preview/dev credentials can still reach real gates. A successful local transaction test is not live gate or backup-rehearsal validation.

**How to apply:** Preserve remote evidence, fence overlapping workers and resident writers, and leave secondaries unarchived until confirmation. Use synthetic controllers and disposable databases for testing; describe live validation limits plainly.