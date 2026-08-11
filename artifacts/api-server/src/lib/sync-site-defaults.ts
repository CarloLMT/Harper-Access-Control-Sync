import { db, unifiSitesTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { logger } from "./logger";

const SITE_DEFAULTS: Array<{
  slug: string;
  name: string;
  host: string;
  port: number;
  tokenEnvKey: string;
  bridgeHost: string | null;
  isActive: boolean;
}> = [
  {
    // Legacy UDMPRO entry — the bridge only knows "west-gate-nvr" as its site ID.
    // Keep in defaults so it stays deactivated on every deploy; do NOT remove.
    slug: "west-gate",
    name: "westgate udmpro",
    host: "192.168.3.157",
    port: 12445,
    tokenEnvKey: "UNIFI_API_TOKEN_WEST_GATE",
    bridgeHost: null,
    isActive: false,
  },
  {
    slug: "palmetto",
    name: "HP Palmetto UDMPRO",
    host: "192.168.1.1",
    port: 12445,
    tokenEnvKey: "UNIFI_API_TOKEN_PALMETTO_ACCESS",
    bridgeHost: "palmettonvr.ngrok.app",
    isActive: false,
  },
  {
    slug: "palmetto-nvr",
    name: "HP Palmetto NVR",
    host: "192.168.1.107",
    port: 12445,
    tokenEnvKey: "UNIFI_API_TOKEN_PALMETTO_NVR",
    bridgeHost: "palmettonvr.ngrok.app",
    isActive: true,
  },
  {
    slug: "west-gate-nvr",
    name: "West Gate NVR",
    host: "192.168.3.157",
    port: 12445,
    tokenEnvKey: "UNIFI_API_TOKEN_WEST_GATE_NVR",
    bridgeHost: "westgate.ngrok.app",
    isActive: true,
  },
  {
    slug: "east-gate-nvr",
    name: "East Gate NVR",
    host: "192.168.1.131",
    port: 12445,
    tokenEnvKey: "UNIFI_API_TOKEN_EAST_GATE_NVR",
    bridgeHost: "eastgate.ngrok.app",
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
      await db.insert(unifiSitesTable).values({
        slug: defaults.slug,
        name: defaults.name,
        host: defaults.host,
        port: defaults.port,
        tokenEnvKey: defaults.tokenEnvKey,
        bridgeHost: defaults.bridgeHost,
        isActive: defaults.isActive,
      });
      logger.info({ slug: defaults.slug }, "sync-site-defaults: inserted new site");
      continue;
    }

    const row = existing[0]!;
    const needsUpdate =
      row.name !== defaults.name ||
      row.host !== defaults.host ||
      row.port !== defaults.port ||
      row.tokenEnvKey !== defaults.tokenEnvKey ||
      row.bridgeHost !== defaults.bridgeHost ||
      row.isActive !== defaults.isActive;

    if (!needsUpdate) continue;

    await db
      .update(unifiSitesTable)
      .set({
        name: defaults.name,
        host: defaults.host,
        port: defaults.port,
        tokenEnvKey: defaults.tokenEnvKey,
        bridgeHost: defaults.bridgeHost,
        isActive: defaults.isActive,
      })
      .where(eq(unifiSitesTable.slug, defaults.slug));

    logger.info(
      {
        slug: defaults.slug,
        before: { name: row.name, host: row.host, port: row.port, tokenEnvKey: row.tokenEnvKey, bridgeHost: row.bridgeHost, isActive: row.isActive },
        after: defaults,
      },
      "sync-site-defaults: updated",
    );
  }
}
