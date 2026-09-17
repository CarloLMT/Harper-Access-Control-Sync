export interface SyncOperationResult {
  success: boolean;
  message: string;
  syncError: string | null;
}

/**
 * Produces the final site status after all independent sync operations have
 * been attempted. Required failures always win over optional warnings.
 */
export function resolveSyncOperationResult(
  requiredFailures: readonly string[],
  optionalWarnings: readonly string[],
): SyncOperationResult {
  if (requiredFailures.length > 0) {
    const syncError = `Required sync operations failed: ${requiredFailures.join("; ")}`;
    return {
      success: false,
      message: optionalWarnings.length > 0
        ? `${syncError} (optional warnings: ${optionalWarnings.join("; ")})`
        : syncError,
      syncError,
    };
  }

  return {
    success: true,
    message: optionalWarnings.length > 0
      ? `Synced (optional warnings: ${optionalWarnings.join("; ")})`
      : "Synced",
    syncError: null,
  };
}