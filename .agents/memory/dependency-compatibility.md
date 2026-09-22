---
name: Dependency compatibility
description: Avoid hiding runtime API breaks behind type casts or global transitive overrides.
---

Check actual installed exports when upgrading archive libraries, and scope security overrides to compatible consumer versions.

**Why:** A namespace cast hid an Archiver major-version API change until backup downloads failed. A global brace-expansion override also forced an incompatible API on newer minimatch consumers. Type checking alone did not establish runtime compatibility.

**How to apply:** Test real ZIP creation and extraction after archive dependency changes. Avoid casting module namespaces to callable functions; check each consumer's declared dependency range before overriding transitive versions.