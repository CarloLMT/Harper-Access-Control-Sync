---
name: Resident list export intent
description: Catch-up list exports are bulk resident-data spreadsheets, not sync-error reports.
---

For Ready to Sync and Review Required, exporting means one file containing the actual information for every matching resident, including address, contact details, plates, PINs, and stored credentials. It must not require individual resident exports.

**Why:** The user explicitly rejected an export of the visible sync-status/error columns and clarified that they needed the underlying resident information in a spreadsheet.

**How to apply:** Keep resident-data exports distinct from saved sync-session reports. Include all matching residents regardless of checkbox selection, use a bulk database fetch rather than per-resident requests, and keep credential downloads staff-only and non-cacheable.

Site comparisons should include the same resident's stored credentials and status across sites, not imply separate people or verified controller credential inventories.

**Why:** The user wants site-based spreadsheets to identify discrepancies and decide who to sync manually. Historical data does not reliably distinguish a site link created by import from one created by a push, and imported PIN tokens may be hashes rather than usable PINs.

**How to apply:** Explain site tabs as linked accounts (imported or synced), preserve source information where known, export all filtered residents across pagination, and label stored status and PIN limitations. Do not initiate syncs as part of exports or testing.