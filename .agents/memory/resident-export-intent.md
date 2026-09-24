---
name: Resident list export intent
description: Catch-up list exports are bulk resident-data spreadsheets, not sync-error reports.
---

For Ready to Sync and Review Required, exporting means one file containing the actual information for every matching resident, including address, contact details, plates, PINs, and stored credentials. It must not require individual resident exports.

**Why:** The user explicitly rejected an export of the visible sync-status/error columns and clarified that they needed the underlying resident information in a spreadsheet.

**How to apply:** Keep resident-data exports distinct from saved sync-session reports. Include all matching residents regardless of checkbox selection, use a bulk database fetch rather than per-resident requests, and keep credential downloads staff-only and non-cacheable.

For UniFi-template exports, do not blanket-omit stored numeric PINs merely because other imported credentials may contain hashes. Include PIN-format numeric strings unchanged, preserving leading zeros; report absent, nonnumeric/hash, or ambiguous values separately.

**Why:** Blanket omission incorrectly produced empty PIN columns despite usable-format stored PIN values. Exporting stored values does not establish that a controller currently accepts them.

**How to apply:** Validate against the supported PIN format and label the export as stored, not live-tested. Never invent replacement PINs or convert hashes into PINs.

Site comparisons should include the same resident's stored credentials and status across sites, not imply separate people or verified controller credential inventories.

When converting a supplied discrepancy list for manual import, preserve its full membership and original order unless the user explicitly requests filtering. Keep warnings separate rather than removing rows.

**Why:** The user rejected reducing supplied lists based on portal sync statuses and identity-review flags; they want to decide which records to import themselves.

**How to apply:** Include every supplied row, including already-synced and review-flagged entries. Preserve the uploaded identity and do not enrich an identity-conflicting row with another person's credentials. Disclose unavailable fields separately.

**Why:** The user wants site-based spreadsheets to identify discrepancies and decide who to sync manually. Historical data does not reliably distinguish a site link created by import from one created by a push, and imported PIN tokens may be hashes rather than usable PINs.

**How to apply:** Explain site tabs as linked accounts (imported or synced), preserve source information where known, export all filtered residents across pagination, and label stored status and PIN limitations. Do not initiate syncs as part of exports or testing.