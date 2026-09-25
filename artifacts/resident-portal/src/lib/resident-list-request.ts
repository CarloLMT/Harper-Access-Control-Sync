import { listResidents } from "@workspace/api-client-react";
import type { ListResidentsParams } from "@workspace/api-client-react";

export type ResidentView = "all" | "sync_eligible" | "unverified_tenants" | "new_registrations";

/** Profile provenance is explicit; site links and sync history do not establish it. */
export function isImportedFromUniFi(source: string | null | undefined): boolean {
  return source === "unifi_import";
}

export function siteStatusLabel(status: string, unifiUserId: string | null): string {
  return status === "not_synced" && !unifiUserId
    ? "No connection recorded"
    : status.replace(/_/g, " ");
}

/** The primary list has no source/sync-eligibility restriction. Workqueues opt in explicitly. */
export function residentListScope(view: ResidentView, archived: boolean): Pick<ListResidentsParams, "archived" | "residentGroup"> {
  return {
    archived: archived ? "true" : undefined,
    residentGroup: archived || view === "all" ? undefined : view,
  };
}

// Bound the entire request, including reading its body. Never turn an error
// into an empty list: that would look like the residents had disappeared.
export async function loadResidentList(
  params: ListResidentsParams,
  signal?: AbortSignal,
  request = listResidents,
  timeoutMs = 20_000,
) {
  const controller = new AbortController();
  const cancel = () => controller.abort(signal?.reason);
  signal?.addEventListener("abort", cancel, { once: true });
  if (signal?.aborted) cancel();
  const timer = setTimeout(() => controller.abort(new Error(
    "Residents took too long to load. Please retry; no resident records have been changed.",
  )), timeoutMs);
  try {
    return await request(params, { signal: controller.signal, cache: "no-store" });
  } catch (error) {
    if (controller.signal.aborted && !signal?.aborted) throw controller.signal.reason;
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
  }
}