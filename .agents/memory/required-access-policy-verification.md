---
name: Required per-site access policy verification
description: Product invariant for deciding whether a resident is truly synced to a UniFi site.
---

Each active UniFi site must resolve at least one of the resident's locally assigned policies against that site's own policy list, assign the site-specific policy ID, and confirm the assignment before the site counts as synced. Do not require every local policy to exist on every controller because the policies are intentionally site-specific.

**Why:** The UniFi Endpoint app does not work without an access policy, and a successful user-account update alone previously hid missing policy assignments.

**How to apply:** Any new sync, retry, import, or status aggregation path must preserve per-site policy IDs, surface missing or unverifiable assignments as site errors, and only report the resident globally synced when all active sites are synced.