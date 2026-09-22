# Resident–UniFi Synchronization Technical Status

**Prepared:** September 17, 2026  
**Purpose:** Technical briefing for the HOA board meeting  
**Data source:** Read-only production database and production application logs

## Executive summary

The resident portal is operational, but resident synchronization is not yet 100% reliable across all four active UniFi NVR sites.

The primary blockers are:

1. Unreliable network tunnels between the hosted application and local UniFi controllers.
2. Controller timeouts during user and access-policy operations.
3. Existing UniFi accounts that cannot be reconciled to a stored UniFi user ID.
4. Residents who are intentionally blocked by business rules, especially tenants without an approved lease.
5. A background-sync design that originally stored queue progress only in server memory.
6. A user-interface status that combines all active sites, even when an operator runs a targeted East/West sync.

The batch identifier feature is not the source of the controller errors. It exposed existing site-level conditions more clearly, but the batch progress and global status presentation currently require improvement.

## Current production position

### Resident-level global status

| Measure | Count | Percentage of 3,683 active residents |
|---|---:|---:|
| Globally synced | 2,218 | 60.2% |
| Global error | 1,274 | 34.6% |
| Global pending | 171 | 4.6% |
| Global not synced | 20 | 0.5% |
| Marked with pending changes | 2,370 | 64.3% |

“Globally synced” currently means that the resident has a successful account record at every active UniFi site. A targeted sync may therefore succeed at East and West while the resident remains globally red because Pool Barn or Palmetto is incomplete.

### Active site account status

| Active site | Account records | Synced | Error | Pending | Current synced rate |
|---|---:|---:|---:|---:|---:|
| East Gate NVR | 3,654 | 2,707 | 946 | 1 | 74.1% |
| West Gate NVR | 3,658 | 3,594 | 58 | 6 | 98.3% |
| HP Palmetto NVR | 3,597 | 1,112 | 210 | 2,275 | 30.9% |
| HP Pool Barn NVR | 3,599 | 1,316 | 9 | 2,274 | 36.6% |

West Gate is currently closest to full synchronization. Pool Barn and Palmetto have large pending populations rather than thousands of explicit controller rejections.

## Controlled batch `SYNC-20260915172036-722A`

### Scope

- Created: September 15, 2026 at 17:20:36 UTC
- Selected sites: East Gate NVR and West Gate NVR
- Assigned residents: 378
- Batch currently marked: completed
- Recorded finish: September 16, 2026 at 20:20:45 UTC

### Attempt history

- 624 operation attempts were recorded.
- 368 unique residents were attempted.
- 10 assigned residents have no recorded attempt.
- 401 operation attempts were recorded as successful.
- 223 operation attempts were recorded as failed.
- Multiple attempts for the same resident account for the difference between 624 attempts and 368 unique residents.

The first worker ran for approximately six minutes before a production restart:

- First recorded completion: September 15 at 17:21:17 UTC
- Last completion before restart: September 15 at 17:26:37 UTC
- Residents processed before restart: 10
- Result of those first 10 operations: 10 successful, 0 failed
- Production process restart began at approximately 17:26:53 UTC

The batch was retried afterward and continued through September 16.

### Current East/West position for batch members

Eight of the 378 members do not currently have an account row at each selected site, so the table below covers 370 members with rows.

| Selected site | Synced | Error | Pending |
|---|---:|---:|---:|
| East Gate NVR | 255 | 114 | 1 |
| West Gate NVR | 345 | 24 | 1 |

“Batch completed” means the background worker reached the end of an execution. It does not mean that every resident synchronized successfully.

## Confirmed error categories

### 1. Tunnel endpoint offline

Production logs contain repeated ngrok `ERR_NGROK_3200` responses. Examples include:

- East Gate NVR endpoint offline.
- HP Palmetto NVR endpoint offline.
- Historical Pool Barn and legacy West Gate endpoints offline.

When a tunnel is offline, the hosted API cannot reach the local bridge or UniFi controller. No application-level retry can succeed until connectivity is restored.

### 2. Tunnel account limits

HP Pool Barn returned ngrok `ERR_NGROK_725`, stating that the account reached its monthly network bandwidth limit. Other historical tunnel records include `ERR_NGROK_4026`, indicating exhausted account credit or a paid traffic-policy problem.

These are infrastructure/account limitations outside the resident synchronization algorithm.

### 3. Controller and bridge timeouts

The controllers returned HTTP 504 responses while:

- Creating or updating UniFi users.
- Fetching access policies.
- Verifying access-policy assignment.

The application retries selected policy operations, but repeated timeouts eventually produce a site-level error. Large batches amplify this problem because every resident can require several sequential controller calls.

### 4. Existing account cannot be reconciled

Some requests return an “email already registered” response, but the subsequent UniFi user search cannot find a dependable user ID. The application deliberately refuses to claim success in this case because it cannot confirm that it found the correct person or verify the required access policy.

Representative application error:

> UniFi account already exists, but its user ID could not be found; access policy was not verified.

This is an identity-reconciliation problem, not simply a duplicate-email warning.

### 5. Invalid controller parameters

Some existing-user updates return UniFi `CODE_PARAMS_INVALID`. This occurs before a successful site result can be recorded. The controller response does not identify which field it rejected, so the exact field cannot be confirmed from the current logs.

### 6. Required access policy not verified

A site is considered synchronized only after:

1. The UniFi user exists or is updated.
2. The correct site-specific access policy is assigned.
3. The assignment is read back and confirmed.

If policy lookup, assignment, or verification fails, the site remains in error even if a UniFi user record exists. This is intentional to prevent a false “synced” status for a resident who still cannot enter.

### 7. Tenant approval gate

There are currently 30 active tenant records without an approved lease expiration. The sync engine blocks these tenants with:

> Tenant lease not approved — approve the tenant registration first.

This is expected business-rule enforcement, not a controller outage.

## How the synchronization works technically

1. The portal submits selected resident IDs and selected site slugs to the API.
2. The API creates a persistent batch identifier and immutable membership records.
3. A background worker processes residents sequentially to avoid flooding the local controllers.
4. For each selected site, the worker:
   - Resolves or creates the UniFi user.
   - Updates profile fields.
   - Synchronizes supported credentials such as plates, PINs, or NFC data.
   - Assigns the required access policy.
   - Reads the policy assignment back for confirmation.
5. A site is successful only if its required operations and policy verification succeed.
6. The resident’s global status is then calculated across every active site, not only the selected sites.

## Application-level gaps

### Queue durability

Batch membership is persistent, but the original worker’s live queue position and counters were held in API-server memory. A publish, crash, or platform restart terminated that worker. The database retained the 378 assigned members, but the process did not automatically resume from resident 11.

### Batch status semantics

The batch can be marked completed when the worker exits even when some members failed or were never attempted. A production-quality queue needs persistent per-member states:

- Waiting
- Running
- Successful
- Failed
- Interrupted

### Status presentation

The batch view currently displays the resident’s global all-site status. This makes Pool Barn and Palmetto problems appear to be failures of an East/West-only batch. Batch-specific selected-site results and global all-site health need to be displayed separately.

## Recommended remediation order

### Immediate infrastructure actions

1. Restore and continuously monitor every active controller tunnel.
2. Resolve the Pool Barn ngrok bandwidth-limit condition.
3. Resolve any ngrok account-credit or traffic-policy restrictions.
4. Confirm the bridge process is listening at each configured local controller address.
5. Test user lookup, user update, and access-policy endpoints at each site before another large run.

### Immediate operational actions

1. Do not publish or restart the API while an in-memory batch worker is active.
2. Run targeted retries by one site and one existing batch at a time.
3. Retry only after that site’s tunnel and access-policy endpoint are healthy.
4. Approve valid tenant leases before retrying those tenants.
5. Keep failed residents in their original batch identifier.

### Required software changes

1. Persist per-member queue state and attempt history in PostgreSQL.
2. Resume interrupted batches automatically after an API restart.
3. Mark a batch “completed with errors” when appropriate; do not equate worker exit with full success.
4. Show selected-site batch results separately from global all-site status.
5. Add controller preflight checks so a large batch cannot start against an offline or limited tunnel.
6. Provide error-category counts and downloadable failure details for each batch.
7. Add a controlled reconciliation workflow for existing UniFi accounts whose user IDs cannot be found.

## Board-level conclusion

The system is partially operational, with West Gate performing strongly and East Gate functioning but affected by a significant historical/current error population. Pool Barn and Palmetto are substantially incomplete, primarily because of pending work and unstable or limited tunnel connectivity.

The main reasons the system is not 100% synchronized are confirmed infrastructure connectivity failures, controller timeouts, account reconciliation failures, required policy-verification safeguards, tenant approval rules, and non-durable background progress. Reaching reliable full synchronization requires both controller/tunnel stabilization and the database-backed queue improvements described above.

## Important interpretation notes

- Counts are a production snapshot and will change as records are retried or edited.
- Site account status is not equivalent to physical access verification at a gate.
- Historical errors remain stored until a later successful site sync replaces them.
- A global resident error does not prove that the most recent targeted site operation failed.# Resident–UniFi Synchronization Technical Status

**Prepared:** September 17, 2026  
**Purpose:** Technical briefing for the HOA board meeting  
**Data source:** Read-only production database and production application logs

## Executive summary

The resident portal is operational, but resident synchronization is not yet 100% reliable across all four active UniFi NVR sites.

The primary blockers are:

1. Unreliable network tunnels between the hosted application and local UniFi controllers.
2. Controller timeouts during user and access-policy operations.
3. Existing UniFi accounts that cannot be reconciled to a stored UniFi user ID.
4. Residents who are intentionally blocked by business rules, especially tenants without an approved lease.
5. A background-sync design that originally stored queue progress only in server memory.
6. A user-interface status that combines all active sites, even when an operator runs a targeted East/West sync.

The batch identifier feature is not the source of the controller errors. It exposed existing site-level conditions more clearly, but the batch progress and global status presentation currently require improvement.

## Current production position

### Resident-level global status

| Measure | Count | Percentage of 3,683 active residents |
|---|---:|---:|
| Globally synced | 2,218 | 60.2% |
| Global error | 1,274 | 34.6% |
| Global pending | 171 | 4.6% |
| Global not synced | 20 | 0.5% |
| Marked with pending changes | 2,370 | 64.3% |

“Globally synced” currently means that the resident has a successful account record at every active UniFi site. A targeted sync may therefore succeed at East and West while the resident remains globally red because Pool Barn or Palmetto is incomplete.

### Active site account status

| Active site | Account records | Synced | Error | Pending | Current synced rate |
|---|---:|---:|---:|---:|---:|
| East Gate NVR | 3,654 | 2,707 | 946 | 1 | 74.1% |
| West Gate NVR | 3,658 | 3,594 | 58 | 6 | 98.3% |
| HP Palmetto NVR | 3,597 | 1,112 | 210 | 2,275 | 30.9% |
| HP Pool Barn NVR | 3,599 | 1,316 | 9 | 2,274 | 36.6% |

West Gate is currently closest to full synchronization. Pool Barn and Palmetto have large pending populations rather than thousands of explicit controller rejections.

## Controlled batch `SYNC-20260915172036-722A`

### Scope

- Created: September 15, 2026 at 17:20:36 UTC
- Selected sites: East Gate NVR and West Gate NVR
- Assigned residents: 378
- Batch currently marked: completed
- Recorded finish: September 16, 2026 at 20:20:45 UTC

### Attempt history

- 624 operation attempts were recorded.
- 368 unique residents were attempted.
- 10 assigned residents have no recorded attempt.
- 401 operation attempts were recorded as successful.
- 223 operation attempts were recorded as failed.
- Multiple attempts for the same resident account for the difference between 624 attempts and 368 unique residents.

The first worker ran for approximately six minutes before a production restart:

- First recorded completion: September 15 at 17:21:17 UTC
- Last completion before restart: September 15 at 17:26:37 UTC
- Residents processed before restart: 10
- Result of those first 10 operations: 10 successful, 0 failed
- Production process restart began at approximately 17:26:53 UTC

The batch was retried afterward and continued through September 16.

### Current East/West position for batch members

Eight of the 378 members do not currently have an account row at each selected site, so the table below covers 370 members with rows.

| Selected site | Synced | Error | Pending |
|---|---:|---:|---:|
| East Gate NVR | 255 | 114 | 1 |
| West Gate NVR | 345 | 24 | 1 |

“Batch completed” means the background worker reached the end of an execution. It does not mean that every resident synchronized successfully.

## Confirmed error categories

### 1. Tunnel endpoint offline

Production logs contain repeated ngrok `ERR_NGROK_3200` responses. Examples include:

- East Gate NVR endpoint offline.
- HP Palmetto NVR endpoint offline.
- Historical Pool Barn and legacy West Gate endpoints offline.

When a tunnel is offline, the hosted API cannot reach the local bridge or UniFi controller. No application-level retry can succeed until connectivity is restored.

### 2. Tunnel account limits

HP Pool Barn returned ngrok `ERR_NGROK_725`, stating that the account reached its monthly network bandwidth limit. Other historical tunnel records include `ERR_NGROK_4026`, indicating exhausted account credit or a paid traffic-policy problem.

These are infrastructure/account limitations outside the resident synchronization algorithm.

### 3. Controller and bridge timeouts

The controllers returned HTTP 504 responses while:

- Creating or updating UniFi users.
- Fetching access policies.
- Verifying access-policy assignment.

The application retries selected policy operations, but repeated timeouts eventually produce a site-level error. Large batches amplify this problem because every resident can require several sequential controller calls.

### 4. Existing account cannot be reconciled

Some requests return an “email already registered” response, but the subsequent UniFi user search cannot find a dependable user ID. The application deliberately refuses to claim success in this case because it cannot confirm that it found the correct person or verify the required access policy.

Representative application error:

> UniFi account already exists, but its user ID could not be found; access policy was not verified.

This is an identity-reconciliation problem, not simply a duplicate-email warning.

### 5. Invalid controller parameters

Some existing-user updates return UniFi `CODE_PARAMS_INVALID`. This occurs before a successful site result can be recorded. The controller response does not identify which field it rejected, so the exact field cannot be confirmed from the current logs.

### 6. Required access policy not verified

A site is considered synchronized only after:

1. The UniFi user exists or is updated.
2. The correct site-specific access policy is assigned.
3. The assignment is read back and confirmed.

If policy lookup, assignment, or verification fails, the site remains in error even if a UniFi user record exists. This is intentional to prevent a false “synced” status for a resident who still cannot enter.

### 7. Tenant approval gate

There are currently 30 active tenant records without an approved lease expiration. The sync engine blocks these tenants with:

> Tenant lease not approved — approve the tenant registration first.

This is expected business-rule enforcement, not a controller outage.

## How the synchronization works technically

1. The portal submits selected resident IDs and selected site slugs to the API.
2. The API creates a persistent batch identifier and immutable membership records.
3. A background worker processes residents sequentially to avoid flooding the local controllers.
4. For each selected site, the worker:
   - Resolves or creates the UniFi user.
   - Updates profile fields.
   - Synchronizes supported credentials such as plates, PINs, or NFC data.
   - Assigns the required access policy.
   - Reads the policy assignment back for confirmation.
5. A site is successful only if its required operations and policy verification succeed.
6. The resident’s global status is then calculated across every active site, not only the selected sites.

## Application-level gaps

### Queue durability

Batch membership is persistent, but the original worker’s live queue position and counters were held in API-server memory. A publish, crash, or platform restart terminated that worker. The database retained the 378 assigned members, but the process did not automatically resume from resident 11.

### Batch status semantics

The batch can be marked completed when the worker exits even when some members failed or were never attempted. A production-quality queue needs persistent per-member states:

- Waiting
- Running
- Successful
- Failed
- Interrupted

### Status presentation

The batch view currently displays the resident’s global all-site status. This makes Pool Barn and Palmetto problems appear to be failures of an East/West-only batch. Batch-specific selected-site results and global all-site health need to be displayed separately.

## Recommended remediation order

### Immediate infrastructure actions

1. Restore and continuously monitor every active controller tunnel.
2. Resolve the Pool Barn ngrok bandwidth-limit condition.
3. Resolve any ngrok account-credit or traffic-policy restrictions.
4. Confirm the bridge process is listening at each configured local controller address.
5. Test user lookup, user update, and access-policy endpoints at each site before another large run.

### Immediate operational actions

1. Do not publish or restart the API while an in-memory batch worker is active.
2. Run targeted retries by one site and one existing batch at a time.
3. Retry only after that site’s tunnel and access-policy endpoint are healthy.
4. Approve valid tenant leases before retrying those tenants.
5. Keep failed residents in their original batch identifier.

### Required software changes

1. Persist per-member queue state and attempt history in PostgreSQL.
2. Resume interrupted batches automatically after an API restart.
3. Mark a batch “completed with errors” when appropriate; do not equate worker exit with full success.
4. Show selected-site batch results separately from global all-site status.
5. Add controller preflight checks so a large batch cannot start against an offline or limited tunnel.
6. Provide error-category counts and downloadable failure details for each batch.
7. Add a controlled reconciliation workflow for existing UniFi accounts whose user IDs cannot be found.

## Board-level conclusion

The system is partially operational, with West Gate performing strongly and East Gate functioning but affected by a significant historical/current error population. Pool Barn and Palmetto are substantially incomplete, primarily because of pending work and unstable or limited tunnel connectivity.

The main reasons the system is not 100% synchronized are confirmed infrastructure connectivity failures, controller timeouts, account reconciliation failures, required policy-verification safeguards, tenant approval rules, and non-durable background progress. Reaching reliable full synchronization requires both controller/tunnel stabilization and the database-backed queue improvements described above.

## Important interpretation notes

- Counts are a production snapshot and will change as records are retried or edited.
- Site account status is not equivalent to physical access verification at a gate.
- Historical errors remain stored until a later successful site sync replaces them.
- A global resident error does not prove that the most recent targeted site operation failed.