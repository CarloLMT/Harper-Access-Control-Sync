---
name: Gate consoles hide PINs and omit plates
description: East/West Gate return salted PIN hashes and omit license_plates for users without plates; identity and read-back rules must not require readable credentials.
---

East and West Gate NVRs return every PIN as a 64-hex salted hash, including in exact user reads. Plain SHA/MD5 of the PIN does not match, checked 2026-12-10. Users with no plates have no `license_plates` field at all, even in detail reads.

Rule: unreadable credentials on *other* console accounts are not matching evidence and must not block creating a new account. Ownership protection comes from the console itself, which rejects duplicate PIN/plate/card assignments; the sync reports those rejections as failures. Do not scan per-user details for credentials, because they add nothing and cost about 45 minutes per gate.

A PIN read-back is accepted when this sync's own write to that exact user returned SUCCESS, the resident has exactly one PIN, and the read-back shows a hash is now set.

**Why:** The old fail-closed rule made new-account creation impossible for anyone with a PIN or plate. No resident with a PIN had synced successfully since 2026-09-29. On 2026-12-10 the user said: "if I am already syncing it then I already reviewed it."

**How to apply:** Don't reintroduce "incomplete/opaque inventory" blocks for new accounts. Name/email/phone and visible-credential conflicts still go to review.

Re-sending the PIN a user already has is refused as a duplicate. If the exact user read then shows a hidden PIN, treat the PIN as already set, not as a failure. **Why:** On 2026-12-10 the user said "it already has a pin on it so why is the system rejecting it." Accepted limitation: if the user has a different PIN and someone else holds ours, the hash can't tell those cases apart.
