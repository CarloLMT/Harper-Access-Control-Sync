---
name: Active-parent uniqueness
description: How to enforce normalized child identifiers when uniqueness depends on whether the parent record is active.
---

When an identifier belongs to a child record but must be unique only among active parent records, do not use a global unique index on the child column. Serialize writes by the normalized identifier, check active parents while holding the lock, and perform the same checks before reactivating an archived parent.

**Why:** A global child index incorrectly lets archived records block valid active assignments, while guarding only child create/update paths allows archived duplicates to bypass the rule when their parent is restored.

**How to apply:** Use one canonical normalizer and transaction-scoped lock across create, update, cleanup, collision resolution, and parent reactivation paths. Acquire multiple locks in sorted order to avoid deadlocks.