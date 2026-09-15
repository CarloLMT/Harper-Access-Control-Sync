---
name: Controlled sync batch membership
description: Durable rules for assigning and retrying large resident sync batches.
---

Residents assigned to a controlled sync batch must remain in that batch permanently. A retry of residents from one batch reuses its identifier; a selection mixing assigned and unassigned residents must be rejected rather than silently moving residents.

**Why:** Large resident runs are processed in groups such as 500. Mutable membership or new identifiers on retry make it unclear which residents were already handled and can cause overlapping runs.

**How to apply:** Create new batches only from residents with no batch membership. After creation, show the unassigned set for the next run. Use the existing batch plus sync-status filters to isolate and retry failures.