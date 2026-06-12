import { db, unifiSitesTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { logger } from "./logger";

const SITE_DEFAULTS: Array<{
  slug: string;
  name: string;
  host: string;
  bridgeHost: string | null;
  isActive: boolean;
}> = [
  {
    slug: "west-gate",
    name: "westgate udmpro",
    host: "192.168.3.1",
    bridgeHost: "replit.ngrok-free.dev",
    isActive: true,
  },
];

export async function syncSiteDefaults(): Promise<void> {
  for (const defaults of SITE_DEFAULTS) {
    const existing = await db
      .select()
      .from(unifiSitesTable)
      .where(eq(unifiSitesTable.slug, defaults.slug))
      .limit(1);

    if (existing.length === 0) {
      logger.info({ slug: defaults.slug }, "sync-site-defaults: site not found, skipping");
      continue;
    }

    const row = existing[0]!;
    const needsUpdate =
      row.name !== defaults.name ||
      row.host !== defaults.host ||
      row.bridgeHost !== defaults.bridgeHost ||
      row.isActive !== defaults.isActive;

    if (!needsUpdate) continue;

    await db
      .update(unifiSitesTable)
      .set({ name: defaults.name, host: defaults.host, bridgeHost: defaults.bridgeHost, isActive: defaults.isActive })
      .where(eq(unifiSitesTable.slug, defaults.slug));

    logger.info(
      { slug: defaults.slug, before: { name: row.name, host: row.host, bridgeHost: row.bridgeHost, isActive: row.isActive }, after: defaults },
      "sync-site-defaults: updated",
    );
  }
}
