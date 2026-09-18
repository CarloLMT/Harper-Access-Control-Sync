---
name: Controlled sync batch membership
description: Durable rules for assigning and retrying large resident sync batches.
---

Residents assigned to a controlled sync batch must remain in that batch permanently. Ordinary bulk retries reuse one batch identifier and reject mixed memberships rather than silently moving residents.

**Why:** Large resident runs are processed in groups such as 500. Mutable membership or new identifiers on retry make it unclear which residents were already handled and can cause overlapping runs.

**How to apply:** Create new batches only from residents with no batch membership. After creation, show the unassigned set for the next run. Use the existing batch plus sync-status filters to isolate and retry failures.

East Gate catch-up is an explicit exception to the single-batch selection restriction, not to immutable membership.

**Why:** The user requested Select All bulk catch-up, which must include eligible residents across existing batches without requiring separate manual runs. This does not authorize approving review-flagged residents or agent-started syncs.

**How to apply:** Preserve existing memberships, batch only previously unassigned residents, and track all participating batches for the one confirmed East-only run. Select All respects the current search and batch filters and excludes review-required rows.