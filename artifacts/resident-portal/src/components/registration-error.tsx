import { AlertTriangle } from "lucide-react";

const IDENTITY_CONFLICT_CODES = new Set([
  "RESIDENT_ADDRESS_CAPACITY",
  "RESIDENT_DUPLICATE_NAME",
  "RESIDENT_EMAIL_EXISTS",
  "RESIDENT_SECONDARY_EMAIL_EXISTS",
]);

export function isResidentIdentityConflict(code: string | undefined): boolean {
  return !!code && IDENTITY_CONFLICT_CODES.has(code);
}

export function RegistrationError({
  message,
  identityConflict,
}: {
  message: string;
  identityConflict: boolean;
}) {
  if (!identityConflict) {
    return <p role="alert" className="text-sm text-destructive">{message}</p>;
  }

  return (
    <div
      role="alert"
      aria-live="assertive"
      className="flex items-start gap-3 rounded-lg border-2 border-amber-400 bg-amber-50 px-4 py-4 text-amber-950 shadow-sm"
    >
      <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-700" aria-hidden="true" />
      <div>
        <p className="font-semibold">We could not submit this registration</p>
        <p className="mt-1 text-sm">{message}</p>
        <p className="mt-2 text-sm font-medium">
          Please contact the HOA office so staff can review the existing household records.
        </p>
      </div>
    </div>
  );
}