---
name: Targeted NVR resync sequencing
description: Constraint for retrying a selected resident set across multiple UniFi sites
---

The bulk sync service permits only one background job at a time. A targeted retry across multiple NVR sites must therefore submit each site separately and wait for the current job to finish before starting the next site.

**Why:** Starting the next site while a job is active is rejected, while a full force re-sync would unnecessarily push every resident instead of only the affected set.

**How to apply:** Reuse the selected resident IDs with one `siteSlug` per request, poll the progress endpoint to completion, then submit the next site.