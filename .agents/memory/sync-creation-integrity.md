---
name: Sync creation integrity
description: Account-creation ambiguity and why archived identity reservations must survive until a verified merge.
---

An uncertain UniFi creation outcome is not permission to retry creation. Reconcile the original attempt or stop for review; transport retries must not silently repeat a user-creation POST.

**Why:** The user explicitly requires existing accounts to be updated instead of duplicated. A timeout can occur after UniFi created the user, and an automatic retry can create a second account.

**How to apply:** Preserve durable creation history across failed persistence, process restarts and retries. Do not add a “retry anyway” override that discards uncertainty.

Archiving a profile does not release its remote-account ownership. Only a reviewed, verified merge can transfer that ownership; creation history must retain its original identity provenance.

**Why:** Generic archive/reassignment would reopen duplicate creation or credential theft. Reparenting all histories during a merge also collides when both residents have an attempt at the same site.

**How to apply:** Reconcile ownership and provenance atomically with approved merge completion, including chained merges. Unrelated archived accounts remain reserved until explicitly resolved.

UniFi employee-number metadata is not a verified portal resident-ID namespace.

**Why:** The controllers may use that field for unrelated HR data. Treating it as our ID risks false matches; rejecting every populated value blocks independently corroborated existing users.

**How to apply:** Neither stamp nor interpret it without explicit capability/namespace verification. Base automatic matching on independent identity evidence.