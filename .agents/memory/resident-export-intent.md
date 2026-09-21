---
name: Resident list export intent
description: Catch-up list exports are bulk resident-data spreadsheets, not sync-error reports.
---

For Ready to Sync and Review Required, exporting means one file containing the actual information for every matching resident, including address, contact details, plates, PINs, and stored credentials. It must not require individual resident exports.

**Why:** The user explicitly rejected an export of the visible sync-status/error columns and clarified that they needed the underlying resident information in a spreadsheet.

**How to apply:** Keep resident-data exports distinct from saved sync-session reports. Include all matching residents regardless of checkbox selection, use a bulk database fetch rather than per-resident requests, and keep credential downloads staff-only and non-cacheable.