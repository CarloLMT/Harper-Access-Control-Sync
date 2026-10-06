---
name: On-site intercom automation boundary
description: Private LAN Playwright worker, outbound-only cloud coordination and live-write approval gates.
---

The user chose an on-site headless Playwright worker rather than internal API replay or cloud browser automation. Admin consoles must not be exposed to the internet; existing ngrok routes intentionally expose only API traffic. Replit coordinates jobs, while the worker connects outbound and uses private LAN console URLs. Clearly label it “unofficial – may break on UniFi Access UI updates.”

**Why:** Both NVRs live on private networks, and the user explicitly refuses public admin-console exposure. API tunnel reachability does not establish browser UI access.

**How to apply:** Validate worker routing to both subnets and dedicated-account MFA locally. Keep console credentials and browser sessions on-site; issue a distinct scoped machine credential for cloud job pickup/results. Design only until approved. Initial live test is one disposable West entry with screenshots and reopen verification; report before resident-sync integration. Later resident writes need separate approval, dry-run, identity readiness, sequential sites and pacing. Unexpected UI or uncertain save stops writes and triggers alert/manual CSV. Leases and retry-safe result uploads do not guarantee exactly-once UI mutations: reconcile uncertain writes rather than blindly retry. Screenshots contain resident data and must stay private.
