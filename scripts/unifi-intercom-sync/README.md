# UniFi Intercom Directory Sync

Creates one `ua_viewer` profile per household unit in the UniFi Access intercom
directory. Visitors at the UA-Intercom see unit names (e.g. "Unit 101", "Lot 405")
instead of scrolling through thousands of individual resident names.

## How it works

1. Reads all active residents from the ResiSync database
2. Groups them by their `unit_number` field
3. For each unit, creates (or updates) a single viewer profile in UniFi with a
   stable key (`employee_number = "unit:101"`)
4. On re-runs, existing profiles are updated — never duplicated

Individual resident profiles synced by the ResiSync staff portal are unaffected.
This script only manages `ua_viewer` profiles (intercom directory entries).

## Prerequisites

- Run from the **Replit workspace** (where `DATABASE_URL` is set automatically)
- The **UniFi bridge** must be running locally with a tunnel active (ngrok or Cloudflare)
- You need a UniFi developer API token

## Usage

```bash
# Preview what will be created — safe, no changes made
pnpm --filter @workspace/scripts run unifi-intercom-sync -- \
  --dry-run

# Live sync
pnpm --filter @workspace/scripts run unifi-intercom-sync -- \
  --unifi-url   https://YOUR-NGROK-DOMAIN.ngrok-free.app \
  --unifi-token YOUR_API_TOKEN

# Live sync targeting a specific site (multi-site setup)
pnpm --filter @workspace/scripts run unifi-intercom-sync -- \
  --unifi-url   https://YOUR-NGROK-DOMAIN.ngrok-free.app \
  --unifi-token YOUR_API_TOKEN \
  --site        palmetto-fabric
```

## All flags

| Flag | Default | Description |
|------|---------|-------------|
| `--unifi-url` | *(required)* | Tunnel URL pointing at the UniFi bridge, e.g. `https://xyz.ngrok-free.app` |
| `--unifi-token` | `UNIFI_API_TOKEN` env | UniFi developer API token. Falls back to the `UNIFI_API_TOKEN` env var if not passed. |
| `--site` | `default` | UniFi site slug sent as `X-Site-Id`. Use `default` for a single-site setup. |
| `--unit-prefix` | `Unit` | Prefix added to each unit number. `"Unit"` → `"Unit 101"`. Set to `""` to use the raw number. |
| `--user-type` | `ua_viewer` | UniFi user type for intercom viewer profiles. Adjust if your firmware uses a different value. |
| `--batch-size` | `10` | Units processed per batch before the batch pause. |
| `--delay-ms` | `300` | Milliseconds between individual API calls. |
| `--batch-pause-ms` | `2000` | Milliseconds pause after each batch of `--batch-size` units. |
| `--dry-run` | `false` | Print what would be created/updated without touching UniFi. |

## Field mapping

| ResiSync DB column | UniFi field | Purpose |
|---|---|---|
| `unit_number` | `first_name` on viewer profile | The name shown on the intercom screen |
| `email` | `user_email` | Primary contact email on the profile |
| `sec_email` | `POST /users/:id/invitations` (best-effort) | Additional call-receiver |

**Stable key:** `employee_number` is set to `"unit:" + slugified unit number`
(e.g. `unit:101`, `unit:lot-405`, `unit:9921-wild-indigo-cir`). This is how the
script identifies existing profiles on re-runs. If a resident's `unit_number`
changes, a new profile will be created with the new key.

## Scheduling (Windows Task Scheduler)

To run this automatically (e.g. nightly at 2 AM):

1. Open **Task Scheduler** → **Create Basic Task**
2. Name: `ResiSync Intercom Sync`
3. Trigger: Daily, 2:00 AM
4. Action: **Start a program**
   - Program: `cmd.exe`
   - Arguments (replace the placeholder values):
     ```
     /c "cd /d C:\path\to\resisync && pnpm --filter @workspace/scripts run unifi-intercom-sync -- --unifi-url https://YOUR-TUNNEL.ngrok-free.app --unifi-token YOUR_TOKEN >> logs\intercom-sync.log 2>&1"
     ```
5. Click Finish. Each run appends to the log file for review.

> **Note:** The bridge (`scripts/unifi-proxy/start.js`) must also be running for
> the sync to reach the controller. Consider scheduling it as a service as well.

## Cleaning up old individual profiles

This script adds unit viewer profiles alongside existing individual resident profiles.
It does **not** remove any profiles already in UniFi. If you want a clean intercom
directory with only unit entries, remove the individual profiles manually from the
UniFi dashboard (Users tab → filter by type → bulk delete), or use a separate
cleanup script calling `DELETE /api/v1/developer/users/:id` for each one.
