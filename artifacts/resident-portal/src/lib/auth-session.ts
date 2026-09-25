import type { AuthUser } from "@workspace/api-client-react";

/** Session capabilities are always read from the server, never inferred from cached identity. */
export async function readSession(fetcher: typeof fetch = fetch): Promise<AuthUser | null> {
  const response = await fetcher("/api/auth/me", { credentials: "include", cache: "no-store" });
  if (!response.ok) return null;
  const data = await response.json() as AuthUser;
  return { ...data, isAdmin: data.isAdmin === true };
}

/** Kept independent of React so stale-session recovery and cleanup can be regression-tested. */
export function watchSession(
  refresh: () => void,
  windowTarget: Pick<Window, "addEventListener" | "removeEventListener">,
  documentTarget: Pick<Document, "addEventListener" | "removeEventListener" | "visibilityState">,
  hasSession: () => boolean,
  schedule: (callback: () => void, ms: number) => () => void = (callback, ms) => {
    const timer = window.setInterval(callback, ms);
    return () => window.clearInterval(timer);
  },
): () => void {
  const visible = () => documentTarget.visibilityState !== "hidden";
  const onFocus = () => { if (visible()) refresh(); };
  const onInterval = () => { if (visible() && hasSession()) refresh(); };
  refresh();
  windowTarget.addEventListener("focus", onFocus);
  documentTarget.addEventListener("visibilitychange", onFocus);
  const cancelInterval = schedule(onInterval, 60_000);
  return () => {
    windowTarget.removeEventListener("focus", onFocus);
    documentTarget.removeEventListener("visibilitychange", onFocus);
    cancelInterval();
  };
}