---
name: Import preview controller limits
description: Why import inventory needs small pages and background polling rather than one long request.
---

Use small, strict inventory pages and one shared background scan for import preview.
Never hold a browser request open until every controller finishes, and never return
an incomplete list as a successful site preview.

**Why:** Live NVR controllers returned 504 for 1,000-user pages. Switching to
100-user pages succeeded but full inventories took minutes, exceeding HTTP timeouts.
Browser retries then overlapped full scans and increased controller load.

**How to apply:** Poll progress via short requests, attach concurrent callers to
the existing scan, and expose users only after a site's complete scan succeeds.
Keep current local resident-linkage flags separate from cached controller data so
an import can update its preview without another expensive controller scan.

Import scanning is explicitly user-initiated, never triggered by opening the page,
polling, focus changes, or cache expiry. A server restart means “Not scanned yet.”

**Why:** The user requested manual scanning to avoid repeated controller load and
background scans that prevent development database replacement.

**How to apply:** Passive reads show the last available result or active progress.
Only the Scan UniFi / Refresh action starts a scan; never add automatic expiry
that silently launches controller reads.

Favor lower controller load over total scan speed.

**Why:** After West Gate NVR timed out on its first small page during a parallel
scan, the user approved sequential scanning and bounded page retries. Parallelism
was a suspected contributor, not a proven root cause.

**How to apply:** Preserve this tradeoff when optimizing scans; do not restore
parallel site requests solely to reduce elapsed time. A site-specific retry must
retain successful inventories from other sites.

Keep the page size fixed throughout each strict inventory scan, including retries.

**Why:** Page-number pagination calculates offsets from page size. Reducing size
partway through a scan changes the offset and can duplicate or skip residents.
East/West Gate timeouts have occurred late in scans, not only on the first page;
reachability alone does not establish that larger pages are safe.

**How to apply:** Choose a conservative size before page one for slow controllers.
If size must change, restart the inventory from page one rather than continuing
with the old page number. Preserve duplicate and total-count validation.

Do not block inventory scan completion on per-account credential enrichment.

**Why:** Credential fields can be omitted from list records. Treating every omission
as a reason for a detail request caused thousands of sequential requests after the
account counter stopped advancing, making completed inventory scans appear stuck.

**How to apply:** Complete preview from list inventory and label omitted export
fields unavailable. Any future full-detail export needs a separate user-initiated,
bounded job with its own progress, cancellation, and request budget.