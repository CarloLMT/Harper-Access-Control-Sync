# ResiSync Ops — Harpers HOA Access & Reporting Platform

A Resident Access Management System for the **Harpers Preserve HOA** community (4,000+ residents). Staff manage resident profiles, vehicles, credentials (PIN/NFC/mobile), and access policies with bidirectional sync to UniFi Access hardware. The UniFi API integration is the data pipeline for **HOA stakeholder reporting** — pulling access events, entry/exit logs, gate usage, and activity patterns to generate reports shared with the HOA board and community stakeholders.

## Run & Operate

- `pnpm --filter @workspace/api-server run dev` — run the API server (port 8080)
- `pnpm run typecheck` — full typecheck across all packages
- `pnpm run build` — typecheck + build all packages
- `pnpm --filter @workspace/api-spec run codegen` — regenerate API hooks and Zod schemas from the OpenAPI spec
- `pnpm --filter @workspace/db run push` — push DB schema changes (dev only)
- Required env: `DATABASE_URL` — Postgres connection string
- Required env: `UNIFI_HOST` — UniFi Access controller hostname (e.g. `192.168.1.1`)
- Required env: `UNIFI_API_TOKEN` — UniFi Access API token (developer token from UniFi dashboard)

## Stack

- pnpm workspaces, Node.js 24, TypeScript 5.9
- Frontend: React 19 + Vite, TanStack Query, Wouter, Radix UI, Tailwind CSS
- API: Express 5
- DB: PostgreSQL + Drizzle ORM
- Validation: Zod (`zod/v4`), `drizzle-zod`
- API codegen: Orval (from OpenAPI spec → React Query hooks + Zod schemas)
- Build: esbuild (CJS bundle)

## Where things live

- `lib/api-spec/openapi.yaml` — OpenAPI spec (source of truth for all endpoints)
- `lib/api-spec/orval.config.ts` — Orval codegen config
- `lib/api-zod/src/generated/api.ts` — Generated Zod schemas (do not hand-edit)
- `lib/api-client-react/src/generated/` — Generated React Query hooks (do not hand-edit)
- `lib/db/src/schema/` — Drizzle schema: residents, vehicles, credentials, access-policies, activity-logs
- `artifacts/api-server/src/routes/` — Express route modules (residents, vehicles, credentials, access-policies, sync, dashboard)
- `artifacts/api-server/src/lib/unifi.ts` — UniFi Access API client
- `artifacts/api-server/src/lib/activity.ts` — Activity logger
- `artifacts/resident-portal/src/pages/` — Frontend pages (dashboard, residents, access-policies, sync)

## Architecture decisions

- Contract-first API: OpenAPI spec drives all codegen; routes validate I/O with generated Zod schemas
- UniFi sync is opt-in per resident (`/api/residents/:id/sync`) or bulk (`/api/sync/residents`); residents carry `sync_status` (not_synced | pending | synced | error)
- `sync_status` is set to `pending` on any resident/vehicle/credential/policy mutation, so staff always know what needs re-syncing
- All writes are logged to `activity_logs` for audit trail; visible in the dashboard feed
- UniFi client gracefully degrades — if `UNIFI_HOST`/`UNIFI_API_TOKEN` are absent, sync returns a clear error instead of crashing

## Product

- **Dashboard** — community stats, role distribution, sync health, and recent activity feed
- **Residents** — searchable/filterable list; add, edit, delete residents; view per-resident vehicles, credentials, and access policies; one-click sync to UniFi
- **Access Policies** — create/manage 8 community locations (gates, pool, amenities); link to UniFi policy IDs; assign/unassign to residents
- **Sync Center** — bulk sync all pending residents, live sync health stats, error log per resident

## User preferences

- Non-technical property management staff are the primary users — keep UI clear and action-oriented
- Sync status should always be visible at a glance (color-coded badges)
- **The UniFi API serves two purposes**: (1) sync resident credentials/access policies TO UniFi hardware, and (2) pull access event data FROM UniFi to build stakeholder reports for the Harpers HOA board
- Reports should be shareable with HOA stakeholders (board members, property management company)
- Community name: **Harpers Preserve HOA**

## Planned Reporting Features (next phase)

Pull from UniFi Access API once connected:
- **Gate activity reports** — entries/exits per gate per day/week/month
- **Resident access history** — who entered, when, through which gate
- **Vehicle LPR logs** — license plate recognition events
- **Peak usage analysis** — busiest times at each gate/amenity
- **Credential usage** — PIN vs NFC vs mobile app vs LPR breakdown
- **Anomaly detection** — failed access attempts, unusual hours
- **Exportable reports** — PDF/CSV for HOA board meetings
- **Stakeholder dashboard** — read-only view for HOA board members

## Sync speed tuning (env vars, all optional)

- `UNIFI_INTER_CALL_DELAY_MS` — pause after each UniFi call (default 150; the old fixed value was 500; 0 disables)
- `SYNC_SITE_CONCURRENCY` — gates one resident syncs to at once (default 4; 1 = one gate at a time)
- `UNIFI_ASSIGN_GROUPS` — set `true` to re-enable group assignment (off by default: no effect on this NVR firmware)
- `UNIFI_SITE_LIST_CACHE_TTL_MS` — reuse of the access-policy/group lists during sync (default 60000)
- UniFi HTTPS connections are kept alive (max 4 sockets per host) instead of reconnecting on every call
- `SYNC_INTER_RESIDENT_DELAY_MS` / `SYNC_INTER_CHUNK_DELAY_MS` — bulk-run pauses between residents and after every 10 (defaults 0 / 1000; old values 250 / 2000)
- `UNIFI_INTER_CALL_DELAY_MS_<SLUG>` — per-gate call spacing, e.g. `UNIFI_INTER_CALL_DELAY_MS_EAST_GATE_NVR=500` for a slow gate
- Reads (GET) that get a 502/503/504 from the bridge are retried once after `UNIFI_GATEWAY_RETRY_DELAY_MS` (default 4000); writes are never retried
- Bridge (`start.js`): waits `--timeout` / `BRIDGE_TIMEOUT_MS` ms for the controller (default 25000, was a fixed 10000; must stay under the portal's 30s limit) and keeps the controller connection alive. The on-site PCs must be restarted with the new start.js for this to apply
- `SYNC_SESSION_PERSIST_INTERVAL_MS` — how often a running bulk sync saves its session report (default 5000; 0 = after every resident, the old behaviour)
- Residents/vehicles/credentials full-table reads in the sync engine are cached and re-read only when a server-side md5 fingerprint of the table changes (`lib/local-table-cache.ts`)

## Gotchas

- Always run `pnpm --filter @workspace/api-spec run codegen` after editing `openapi.yaml` before editing route handlers
- `lib/api-zod/src/index.ts` must only contain `export * from "./generated/api";` — orval used to overwrite it
- The `UnassignAccessPolicy` route uses `and()` to combine two `.where()` conditions (Drizzle chaining doesn't merge them)
- UniFi base URL: `https://${UNIFI_HOST}/api/v1/developer/...` with header `X-API-KEY: <token>`

## Pointers

- See the `pnpm-workspace` skill for workspace structure, TypeScript setup, and package details
