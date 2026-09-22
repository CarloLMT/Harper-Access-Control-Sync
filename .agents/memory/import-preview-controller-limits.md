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