---
name: Unofficial intercom automation boundary
description: Browser automation replaces internal API replay; approval gates for live directory writes.
---

The user chose headless Playwright through the Access web console instead of an internal browser-API replay adapter. Clearly label it “unofficial – may break on UniFi Access UI updates.”

**Why:** The official API cannot manage directory entries or call receivers; the user wants UI automation but requires a connectivity report and confirmation before implementation.

**How to apply:** Confirm usable console UI routes and dedicated-account MFA requirements, then stop for approval. API tunnel reachability does not establish browser UI access. Use dedicated secure console credentials, not reused staff/cloud secrets. First live test is one disposable West Gate entry with screenshots and reopen/read verification after each action; report before resident-sync integration. Later resident writes require separate approval, dry-run, verified identity readiness, sequential sites and pacing. Unexpected UI or uncertain save halts writes and triggers an alert plus truthful manual CSV; never blindly retry mutations or expose resident screenshots publicly.
