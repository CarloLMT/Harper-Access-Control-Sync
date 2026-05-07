import { db } from "@workspace/db";
import { activityLogsTable } from "@workspace/db";

type EntityType = "resident" | "vehicle" | "credential" | "policy";
type Action = "created" | "updated" | "deleted" | "synced" | "sync_failed" | "policy_assigned" | "policy_removed";
type Status = "success" | "error" | "info";

export async function logActivity(
  entityType: EntityType,
  entityId: number,
  entityName: string,
  action: Action,
  status: Status = "info",
  message?: string
): Promise<void> {
  try {
    await db.insert(activityLogsTable).values({
      entityType,
      entityId,
      entityName,
      action,
      status,
      message: message ?? null,
    });
  } catch {
    // Non-critical — don't let logging failures break the main flow
  }
}
