---
name: Import identity safety
description: Why controller inventories must be resolved to people conservatively rather than imported as one resident per account.
---

Controller account totals are not unique resident totals. Reconcile cross-site accounts to existing people, but require staff confirmation when only a name supports a match. Preserve populated portal information instead of silently overwriting it with controller values.

**Why:** The user expects the same resident on several NVRs to remain one person in the portal. Controller inventories can lack email/address evidence, and residents can share names or contact information. Treating each site account as a new resident inflates counts; guessing identity can assign somebody else's access credentials.

**How to apply:** Keep matching and duplicate-profile cleanup separate. Never assume an unscoped legacy UniFi ID proves linkage to every site. Explain partial enrichment separately from saved identities, and retain manual review rather than weakening evidence requirements to reduce the review queue.

Staff confirmation of name-only suggestions may be batched, but names must never
be relabelled as verified identifiers.

**Why:** Thousands of individual dropdown confirmations are impractical; the
confirmation requirement is about informed ownership approval, not repetitive clicks.

**How to apply:** Show the proposed pairs, permit exclusions, require explicit
acknowledgement, reject ambiguous or conflicting owners, and revalidate on commit.

Missing import progress is an uncertain outcome, not authorization to rerun an import or proof that nothing was saved.

**Why:** Live progress initially follows the existing process-local job approach. A server restart can remove that progress after profiles committed but before controller enrichment finished.

**How to apply:** Keep duplicate actions blocked while the outcome is unknown. Future durable-job work must distinguish committed profiles from incomplete enrichment and reconcile interrupted jobs before offering a retry.