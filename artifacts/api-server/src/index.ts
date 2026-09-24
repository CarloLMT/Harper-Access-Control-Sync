import app from "./app";
import { logger } from "./lib/logger";
import { startEventPuller } from "./lib/event-puller";
import { cleanupDuplicatesOnce } from "./lib/cleanup-duplicates";
import { cleanupDuplicatesPhase2 } from "./lib/cleanup-phase2";
import { normalizeVehiclePlatesOnce } from "./lib/normalize-vehicle-plates";
import { startBackupScheduler } from "./lib/backup";
import { startLeaseExpiryEnforcer } from "./lib/lease-expiry-enforcer";
import { syncSiteDefaults } from "./lib/sync-site-defaults";
import { startConsoleVerificationRecovery } from "./lib/console-verification";
import { runBackgroundOperation } from "./lib/dev-maintenance";

const rawPort = process.env["PORT"];

if (!rawPort) {
  throw new Error(
    "PORT environment variable is required but was not provided.",
  );
}

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

app.listen(port, (err) => {
  if (err) {
    logger.error({ err }, "Error listening on port");
    process.exit(1);
  }

  logger.info({ port }, "Server listening");
  // Preview shares credentials with live controllers. Rebuilding Preview must
  // not launch cleanup, lease enforcement, or recovery work as a side effect.
  // Explicit staff actions remain available; production keeps its schedulers.
  if (process.env["NODE_ENV"] === "development") {
    logger.info("Preview background startup jobs disabled; explicit staff actions remain available");
    return;
  }
  startEventPuller();
  startBackupScheduler();
  startLeaseExpiryEnforcer();
  runBackgroundOperation("startup duplicate cleanup", cleanupDuplicatesOnce).catch((e) =>
    logger.error({ err: e }, "cleanup-duplicates: unexpected error")
  );
  runBackgroundOperation("startup phase two cleanup", cleanupDuplicatesPhase2).catch((e) =>
    logger.error({ err: e }, "cleanup-phase2: unexpected error")
  );
  runBackgroundOperation("startup vehicle plate normalization", normalizeVehiclePlatesOnce).catch((e) =>
    logger.error({ err: e }, "normalize-vehicle-plates: unexpected error")
  );
  runBackgroundOperation("startup site defaults sync", syncSiteDefaults).catch((e) =>
    logger.error({ err: e }, "sync-site-defaults: unexpected error")
  );
  startConsoleVerificationRecovery();
});
