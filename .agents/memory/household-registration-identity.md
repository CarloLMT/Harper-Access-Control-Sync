---
name: Household registration identity
description: Why a profile's secondary contact (sec*) is excluded from sync identity when it names a different person.
---

The self-registration form creates two profiles for a two-person household. It also copies the partner's email and phone into the primary's sec* fields. When the sec* fields carry a first name different from the person's own, those contacts belong to the partner, so sync identity must ignore them: no duplicate blocks, no console matching, no creation keys. A sec* contact with no separate name, or the same name, still counts as the person's own.

**Why:** In production on 2026-12-05, about 35 of 145 pending registrations were blocked as "another local profile shares this contact" purely because of this copy. The user approved the relaxation. Matches on the person's own name, email or phone still block.

**How to apply:** Older creation records may include the partner's keys. Accept the legacy fingerprint for the record's owner, and ignore the owner's partner keys when checking other profiles. Local-only duplicate checks must run before any full console scan.
