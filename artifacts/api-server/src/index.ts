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
  startEventPuller();
  startBackupScheduler();
  startLeaseExpiryEnforcer();
  cleanupDuplicatesOnce().catch((e) =>
    logger.error({ err: e }, "cleanup-duplicates: unexpected error")
  );
  cleanupDuplicatesPhase2().catch((e) =>
    logger.error({ err: e }, "cleanup-phase2: unexpected error")
  );
  normalizeVehiclePlatesOnce().catch((e) =>
    logger.error({ err: e }, "normalize-vehicle-plates: unexpected error")
  );
  syncSiteDefaults().catch((e) =>
    logger.error({ err: e }, "sync-site-defaults: unexpected error")
  );
  startConsoleVerificationRecovery();
});
