---
name: Unofficial intercom API boundary
description: Authorized internal-browser-API pilot and safety gates for intercom automation.
---

The user explicitly authorized an isolated internal Access browser-API proof of
concept after the official directory API limitation was established. Do not keep
treating all unofficial API work as prohibited, and do not extend this permission
to guessed endpoints or unrestricted resident writes.

**Why:** The user wants automatic directory and receiver updates, not only manual
worksheets, and understands that unofficial APIs may break after updates.

**How to apply:** Require sanitized browser evidence, dedicated secure console
authentication, and the label “unofficial API – may break on firmware updates.”
The initial live test is restricted to one disposable West Gate entry and a test
receiver. Report that result before building resident-sync integration. Preserve
both-site identity/duplicate readiness gates for later real-resident writes.
Failures and unknown outcomes stop jobs; do not blindly retry mutations. Access
version changes require isolated validation before affected jobs resume, without
silently authorizing tests on other sites.
