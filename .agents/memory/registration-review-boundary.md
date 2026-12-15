---
name: Registration review versus console repair
description: User-required separation of new registration review from established resident sync errors.
---

Pending Registrations is only for actual pending registration submissions, displayed as Pending or Error. A resident already successfully synced on a console must not return to that queue because another console failed. Preserve those failures in resident console-sync views instead of hiding them or pretending all sites succeeded.

**Why:** The user explicitly called the current queue misleading and requested a systematic fix rather than brute-force account repairs. A submission-origin flag or global all-console sync error does not itself establish pending registration.

**How to apply:** Keep list/count/detail review classification consistent and distinguish initial registration from subsequent partial-sync repair. Successful site history matters even after later failures; account IDs alone are not success evidence. Never clear ownership, rewrite sync states or run live retries just to make the queue look correct. Identity ambiguity requires review, not guessed links or duplicate creation.

**Selecting = approving (2026-12-12):** The user said "if im already syncing it, means i already approved it." Choosing residents and pressing Sync must never be refused because they self-registered. Only archived profiles and tenants without an approved lease are refused. The "sync all pending" bulk mode still skips registrations nobody has selected.

**Resident list excludes the queues (2026-12-12):** The user said "the resident list shouldn't contain the people that are in the pending registration and tenant registration." The Residents page leaves out pending registrations and tenants without an approved lease; they appear there only after a successful sync or lease approval.

**Sync review (2026-12-15):** Staff reiterated “i already reviewed, therefore, i sync” for console retries too. Do not ask them to repeat a generic review. If an existing gate account is ambiguous, distinguish verifying that specific link from approving the resident.
