---
name: Plate formatting cleanup
description: Why stored plate normalization must include historical ownership-collision groups.
---

Normalize the stored representation of every non-empty license plate, including rows in historical collision groups. Removing spaces/hyphens and uppercasing does not transfer, merge, delete, or choose ownership.

**Why:** Skipping collision groups left malformed values in the database and allowed hyphenated plates to keep causing UniFi LPR failures. Duplicate ownership is a separate problem protected by the sync circuit breaker and resolved only through deliberate staff review.

**How to apply:** Any backfill or cleanup for plate formatting should retain each vehicle and resident relationship, normalize all candidate rows, and mark eligible active residents pending for resync. Never infer an owner during formatting cleanup.

Record one activity entry per corrected vehicle before the malformed-value predicate disappears. The Sync Center uses that audit trail to keep the affected resident names and corrected plates available for targeted resync after cleanup.

A historical per-site `synced` state is not proof that a later plate correction reached UniFi. Correction status must only count a site as synced when its successful sync timestamp is at or after the resident's latest plate-correction timestamp.

The Sync Center batch must combine correction audit history with currently malformed vehicle rows. Otherwise collision-group records still awaiting cleanup disappear from the resident resync list.