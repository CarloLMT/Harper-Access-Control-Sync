---
name: Backup history rollout safety
description: Protecting mixed historical backup data while old and new deployment versions overlap.
---

Preserve ambiguous historical backups without inferring their database origin from filenames.
Keep environment isolation in storage and history labels, not in recovery filenames or Restore from Backup wording.

**Why:** The user approved separating retention while preserving mixed history, and explicitly wants neutral restore/recovery naming.

**How to apply:** Never reclassify legacy files as production or development without independent evidence.

During storage migrations, protected destinations must be outside every prefix an older deployed version lists for retention.

**Why:** Updating the workspace does not update production. An older instance can still recursively prune its shared folder, including newly introduced subfolders. Copy rather than move and preserve late arrivals until the older deployment is replaced.

**How to apply:** Check old cleanup scope before choosing destination paths; do not rely on new filtering rules to protect files from still-running older code.