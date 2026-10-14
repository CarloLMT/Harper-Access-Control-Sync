---
name: Console verification evidence
description: Separate live read-only verification from stored sync history and infrastructure diagnosis.
---

Treat recorded sync outcomes as historical evidence, not a live console inventory or present-day tunnel/billing diagnosis. Use active-site read-only snapshots for current verification, and retain historical records without presenting inactive-site errors as current failures.

**Why:** Stored errors on an inactive legacy site were mistaken for a current ngrok credit problem, despite the user's current endpoint working. An old status badge does not establish current controller state or account limits.

**How to apply:** Never infer when an error occurred from a last-success timestamp alone. Report the source and freshness of every status. Incomplete inventory cannot prove a user is missing. Policy-read failures mean unknown, not a missing policy. Keep the last complete snapshot separate from incomplete attempts. User/policy verification does not certify credentials or physical gate entry.

For this product, a request for “accurate sync progress” means progress of the actual push job per console, not a separate inventory-verification feature.

**Why:** The user explicitly rejected the added verification panel and its Unknown/Stale states as unrelated to the progress indicator they wanted. They later requested the East Gate catch-up card on the Residents page too, specifically because the Successful / Failed / Remaining display was easier to read.

**How to apply:** Derive progress from actual console start/completion outcomes, distinguish successful pushes, failed pushes, and work never attempted, and label stopped jobs honestly. Do not reintroduce a “Verify Now” workflow unless explicitly requested. Do not infer per-console success from the resident's global status across other consoles.

Attribute repair failures using the live job and current authenticated site-access response, not a prior error from a production read replica or the order of submitted resident IDs.

**Why:** During a selected repair, a historical timeout on one selected resident was initially confused with the live job's omitted-plate-list failure on another. Selected IDs do not establish execution order, and recorded errors can predate the current attempt.

**How to apply:** Establish actual attempt membership and current outcomes before diagnosing a batch. Keep original audit counts separate from post-repair counts, and never equate a stopped batch with all selected residents having been attempted.

Discrepancy catch-up is now staff-operated: do not resume agent-run production repair batches merely because a fix has been published.

**Why:** After the audit and pilot, the user explicitly requested a separate page and said they would perform the sync themselves.

**How to apply:** Provide live discrepancy lists and manual, confirmed, site-targeted controls. Do not start production syncs for testing or continue the earlier scripted repair authorization without a new explicit request.

Treat development sync controls as capable of affecting real consoles, not as a safe test sandbox.

**Why:** This workspace has usable console credentials in development. Type checks alone also missed selection/progress lifecycle problems in the manual sync UI; a browser test must exercise those controls without granting real access.

**How to apply:** Intercept all API traffic in browser interaction tests with synthetic resident/job responses; test backend eligibility and destination guards separately with mocks. Cover zero-selection controls, other-site jobs, stopped/partial progress, and uncertain POST outcomes. Never submit a real sync just to prove the button works.

Use one mock-or-abort API route handler for browser safety checks. A more-specific
handler using `route.continue()` bypasses earlier catch-all handlers rather than
delegating to them.

**Why:** A mocked resident-detail test let ancillary GETs reach the authenticated
server despite an earlier catch-all. No live mutation was recorded, but the test
could not be called fully network-isolated.

**How to apply:** Install interception before navigation in a fresh context,
abort unknown API paths, and never use `route.continue()` for API requests in
mock-only tests against this environment.

Bulk catch-up should continue after individual resident failures and provide a saved, interactive online resident-by-resident report; do not reintroduce stop-on-first-error or make CSV the primary report.

**Why:** The user explicitly rejected automatic stopping after a credential failure, then clarified that the online report must let staff select failed attempts for retry; CSV is optional. Existing immutable batch membership can span multiple retry sessions, so a batch alone does not identify a report.

**How to apply:** Preserve approval, lease, and credential-completion checks. Distinguish failed attempts from residents not attempted; retain successful and failed outcomes independently for each session. Derive retry destinations from the selected original attempts, never from a union that adds another resident's consoles on a later retry. Only an explicit Stop or a fatal job/accountability error should end processing early. Never interpret this behavior change as permission to approve residents or start live jobs on the user's behalf.