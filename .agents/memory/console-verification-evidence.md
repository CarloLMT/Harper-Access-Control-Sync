---
name: Console verification evidence
description: Separate live read-only verification from stored sync history and infrastructure diagnosis.
---

Treat recorded sync outcomes as historical evidence, not a live console inventory or present-day tunnel/billing diagnosis. Use active-site read-only snapshots for current verification, and retain historical records without presenting inactive-site errors as current failures.

**Why:** Stored errors on an inactive legacy site were mistaken for a current ngrok credit problem, despite the user's current endpoint working. An old status badge does not establish current controller state or account limits.

**How to apply:** Never infer when an error occurred from a last-success timestamp alone. Report the source and freshness of every status. Incomplete inventory cannot prove a user is missing. Policy-read failures mean unknown, not a missing policy. Keep the last complete snapshot separate from incomplete attempts. User/policy verification does not certify credentials or physical gate entry.