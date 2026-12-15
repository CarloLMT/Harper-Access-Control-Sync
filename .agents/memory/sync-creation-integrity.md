---
name: Sync creation integrity
description: Account-creation ambiguity and why archived identity reservations must survive until a verified merge.
---

Never silently retry creation at the transport level. On 2026-12-15 staff clarified that an unknown outcome alone must not block a new sync. Reconcile against the target gate on retry, then allow one creation if no match is found. Failed lookups are not evidence of absence.

**Why:** The user explicitly requires existing accounts to be updated instead of duplicated. A timeout can occur after UniFi created the user, and an automatic retry can create a second account.

**How to apply:** Preserve durable creation history across failed persistence, process restarts and retries. Do not add a “retry anyway” override that discards uncertainty.

Archiving a profile does not release its remote-account ownership. Only a reviewed, verified merge can transfer that ownership; creation history must retain its original identity provenance.

**Why:** Generic archive/reassignment would reopen duplicate creation or credential theft. Reparenting all histories during a merge also collides when both residents have an attempt at the same site.

**How to apply:** Reconcile ownership and provenance atomically with approved merge completion, including chained merges. Unrelated archived accounts remain reserved until explicitly resolved.

UniFi employee-number metadata is not a verified portal resident-ID namespace.

**Why:** The controllers may use that field for unrelated HR data. Treating it as our ID risks false matches; rejecting every populated value blocks independently corroborated existing users.

**How to apply:** Neither stamp nor interpret it without explicit capability/namespace verification. Base automatic matching on independent identity evidence.

Credential evidence must be used before creating an unlinked resident account, but a single shared credential must not establish identity.

**Why:** The user manually entered accounts in UniFi and explicitly requested plate, PIN, email and name matching to link those existing accounts instead of duplicating them. Shared household credentials can point to different people.

**How to apply:** Require corroboration and stop on conflicting account candidates. Never interpret masked or hashed PINs as plaintext or treat unavailable credential inventories as proof of absence. Keep credential values out of diagnostic errors and logs.
**Shared contacts (2026-12-16):** The user said “if i press sync, i expect it to sync” and rejected extra same/different-person buttons. Resolve a clearly different person's shared email within the original Sync; retain portal contact data and never overwrite the other account.

**Why:** Staff have already approved the resident. A gate-specific email conflict is not a duplicate PIN or proof that an account belongs to the resident. Only an explicit email rejection permits a changed creation payload, not a transport timeout.
