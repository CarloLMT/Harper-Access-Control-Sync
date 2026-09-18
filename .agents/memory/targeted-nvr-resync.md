---
name: Targeted NVR resync sequencing
description: Constraint for retrying a selected resident set across multiple UniFi sites
---

The bulk sync service permits only one background job at a time. Separate site-targeted bulk requests must wait for each preceding job to finish; a report-driven retry can instead use one job with a different failed-site target set for each resident.

**Why:** Starting another job while one is active is rejected, while a full force re-sync unnecessarily pushes residents or consoles that already succeeded. The user wants selected failed attempts retried directly from the online report.

**How to apply:** For separate site requests, reuse selected resident IDs with one `siteSlug` per request and poll to completion before submitting the next. For report retries, use the saved failed-attempt scope per resident; preserve it through subsequent retries instead of applying the session's combined site list to everyone.