---
name: zod.coerce.boolean() query param bug
description: Why boolean OpenAPI params should use string enums for query strings
---

When a query param is typed as `type: boolean` in OpenAPI, orval generates
`zod.coerce.boolean()`. Zod's coerce uses JavaScript's `Boolean()` function.
`Boolean("false") === true` because "false" is a non-empty string.

**Why:** This caused the residents list to show 0 results in production.
The frontend sent `?archived=false` (string), the backend coerced it to
`true`, and `if (archived)` triggered the "show archived" filter.

**How to apply:** For any boolean-style query param that travels over HTTP
as a string, use `type: string, enum: ["true", "false"]` in the OpenAPI spec
(same as `selfRegistered`). Check the backend with `=== "true"` not truthy.
Never use `type: boolean` for URL query params unless the client sends
actual JSON booleans (not applicable for GET requests).
