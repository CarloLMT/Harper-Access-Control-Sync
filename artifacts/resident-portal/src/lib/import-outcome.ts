export function getImportOutcome(result: {
  imported: number;
  linked: number;
  updated: number;
  errors: string[];
}) {
  const saved = result.imported + result.linked + result.updated;
  const hasErrors = result.errors.length > 0;
  return {
    hasErrors,
    failed: hasErrors && saved === 0,
    title: hasErrors ? (saved === 0 ? "Import failed" : "Import completed with errors") : "Import complete",
    description: hasErrors && saved === 0
      ? "No accounts were saved by this attempt. Review the errors below before retrying."
      : `${saved} accounts processed successfully.`,
  };
}