---
name: Per-resident inventory scans
description: User declined sharing one gate user-list scan across a bulk sync run; slow unlinked-resident syncs are accepted.
---

Each unlinked resident's sync reads the full user list at each gate, which takes about 10 minutes per gate at the 25-user page size on East and West Gate. Do not replace this with one inventory per run or a cached snapshot.

**Why:** On 2026-12-05 the user was offered a per-run shared inventory with a 30-minute expiry, explicitly to fix slow pending-registration bulk syncs, and chose to keep the current behavior. Duplicate-account prevention takes priority over speed.

**How to apply:** If sync slowness comes up again, explain this cost. Don't propose snapshot caching again unless the user raises it. Speedups that keep a fresh full read for each unlinked resident are fine to suggest.
