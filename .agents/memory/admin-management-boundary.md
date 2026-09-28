---
name: Admin management boundary
description: Why management-page access is limited to a single verified principal rather than the staff role.
---

Keep management-page access restricted to the one verified built-in admin principal. The staff role alone must not grant admin access, and a matching display name is never authorization.

**Why:** The user explicitly requested that only the existing Admin User account access the management pages shown in their screenshot; they did not request promotion of all staff or a general multi-admin role.

**How to apply:** Preserve the server-verified account boundary when adding management pages. Regular staff still need dashboard, residents and pending-registration workflows and their necessary shared lookups. Broader admin delegation needs a separate explicit decision.

Do not renew authentication cookies on unrelated background API responses.

**Why:** A delayed response can arrive after logout or another login and restore or overwrite the browser cookie. Absolute login-session expiry was chosen to avoid that race; adding rolling expiry back casually would reintroduce it.

**How to apply:** Keep explicit login/logout cookie writes ordered. If rolling sessions are later required, use a server-revocable session design and verify delayed-response/logout races instead of reinstating per-request cookie refresh.