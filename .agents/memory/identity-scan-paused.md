---
name: Identity duplicate scan paused
description: New-account name/email duplicate checks (local + full gate read) are paused for speed; PIN uniqueness is enforced instead.
---

Since 2026-12-12 the sync skips the name/email/phone duplicate check for unlinked residents: no local name/contact block, no full gate read (West ~3,900 / East ~3,800 users, 25 per page, 10-13 minutes per gate). As of 2026-12-15 staff want historical portal PIN collisions not to block sync: UniFi decides PIN conflicts per gate. Keep PIN uniqueness at save and plate/NFC ownership checks.

**Why:** The user said "for now, we are running out of time, pause the duplicate check but retain for the pin." Single-gate syncs of new residents took 10+ minutes.

**How to apply:** It is a single flag in the sync engine. Re-enable only when the user asks. Gates support GET /users/search?keyword= (name/email, about 0.5 s, not plates). That is the fast alternative if the check comes back.

PINs are now unique at save time: the server rejects a PIN another non-archived resident has, and generates unused PINs itself. The old duplicates came from random client-side 6-digit PINs that were never checked against other residents.

While paused, every new gate account gets a non-blocking possible-duplicate log (portal name/email/phone plus gate search by name and email). The user asked for this on 2026-12-12. Gate search results are keyword matches, so each hit must be re-checked for an exact name, email or phone match before it is reported.
