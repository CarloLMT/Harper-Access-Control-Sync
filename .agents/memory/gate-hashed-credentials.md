---
name: Gate consoles hide PINs and omit plates
description: East/West Gate return salted PIN hashes and omit license_plates for users without plates; identity and read-back rules must not require readable credentials.
---

East and West Gate NVRs return every PIN as a 64-hex salted hash, including in exact user reads. Plain SHA/MD5 of the PIN does not match, checked 2026-12-10. Users with no plates have no `license_plates` field at all, even in detail reads.

Rule: unreadable credentials on *other* console accounts are not matching evidence and must not block creating a new account. Ownership protection comes from the console itself, which rejects duplicate PIN/plate/card assignments; the sync reports those rejections as failures. Do not scan per-user details for credentials, because they add nothing and cost about 45 minutes per gate.

A PIN read-back is accepted when this sync's own write to that exact user returned SUCCESS, the resident has exactly one PIN, and the read-back shows a hash is now set.

**Why:** The old fail-closed rule made new-account creation impossible for anyone with a PIN or plate. No resident with a PIN had synced successfully since 2026-09-29. On 2026-12-10 the user said: "if I am already syncing it then I already reviewed it."

**How to apply:** Don't reintroduce "incomplete/opaque inventory" blocks for new accounts. Name/email/phone and visible-credential conflicts still go to review.

A duplicate-PIN refusal from the gate is ALWAYS a failure, even when the account already shows a hidden PIN. **Why:** On 2026-12-10 the user said "we cant have duplicate pins" and had a brief "treat as already set" change reverted. **How to apply:** Only a SUCCESS write to the exact user, or a plain-text match, confirms a PIN.
