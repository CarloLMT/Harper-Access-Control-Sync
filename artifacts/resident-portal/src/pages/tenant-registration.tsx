import { useRef, useState } from "react";
import { useLocation } from "wouter";
import { Shield, CheckCircle2, ArrowLeft, Paperclip, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";

const toTitleCase = (val: string) =>
  val.replace(/(?:^|\s)\S/g, (c) => c.toUpperCase());

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const ALLOWED_TYPES = ["application/pdf", "image/jpeg", "image/png", "image/webp", "image/gif"];

function Field({
  id,
  label,
  required,
  type = "text",
  placeholder,
  value,
  onChange,
  disabled,
  autoFocus,
  autoComplete,
}: {
  id: string;
  label: string;
  required?: boolean;
  type?: string;
  placeholder?: string;
  value: string;
  onChange: (v: string) => void;
  disabled?: boolean;
  autoFocus?: boolean;
  autoComplete?: string;
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>
        {label}
        {required && <span className="text-destructive ml-0.5">*</span>}
      </Label>
      <Input
        id={id}
        type={type}
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        disabled={disabled}
        autoFocus={autoFocus}
        autoComplete={autoComplete}
        className="h-9"
      />
    </div>
  );
}

export default function TenantRegistration() {
  const [, navigate] = useLocation();
  const [submitted, setSubmitted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [address, setAddress] = useState("");
  const [propertyAddress, setPropertyAddress] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");

  const [landlordName, setLandlordName] = useState("");
  const [landlordPhone, setLandlordPhone] = useState("");
  const [landlordEmail, setLandlordEmail] = useState("");
  const [leaseStart, setLeaseStart] = useState("");
  const [leaseEnd, setLeaseEnd] = useState("");
  const [notes, setNotes] = useState("");

  const [leaseFile, setLeaseFile] = useState<File | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0] ?? null;
    if (!file) { setLeaseFile(null); return; }
    if (!ALLOWED_TYPES.includes(file.type)) {
      setError("Only PDF, JPEG, PNG, WebP, or GIF files are accepted for the lease document.");
      e.target.value = "";
      return;
    }
    if (file.size > MAX_FILE_BYTES) {
      setError("Lease document must be 10 MB or smaller.");
      e.target.value = "";
      return;
    }
    setError("");
    setLeaseFile(file);
  }

  function removeFile() {
    setLeaseFile(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");

    if (!firstName.trim() || !lastName.trim() || !address.trim() || !email.trim() || !phone.trim()) {
      setError("Please fill in all required fields.");
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setError("Please enter a valid email address.");
      return;
    }
    if (!leaseFile) {
      setError("Please attach your lease agreement before submitting.");
      return;
    }

    const fd = new FormData();
    fd.append("firstName", firstName.trim());
    fd.append("lastName", lastName.trim());
    fd.append("address", address.trim());
    if (propertyAddress.trim()) fd.append("propertyAddress", propertyAddress.trim());
    fd.append("email", email.trim());
    fd.append("phone", phone.trim());
    if (landlordName.trim()) fd.append("landlordName", landlordName.trim());
    if (landlordPhone.trim()) fd.append("landlordPhone", landlordPhone.trim());
    if (landlordEmail.trim()) fd.append("landlordEmail", landlordEmail.trim());
    if (leaseStart.trim()) fd.append("leaseStart", leaseStart.trim());
    if (leaseEnd.trim()) fd.append("leaseEnd", leaseEnd.trim());
    if (notes.trim()) fd.append("notes", notes.trim());
    if (leaseFile) fd.append("leaseDocument", leaseFile, leaseFile.name);

    setSubmitting(true);
    try {
      const res = await fetch("/api/auth/tenants/register", {
        method: "POST",
        body: fd,
      });
      if (!res.ok) {
        const data = await res.json() as { error?: string };
        setError(data.error ?? "Registration failed. Please try again.");
        return;
      }
      setSubmitted(true);
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch {
      setError("Registration failed. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen flex items-start justify-center bg-muted/40 p-4 pt-8">
      <div className="w-full max-w-2xl space-y-6">

        <div>
          <button
            type="button"
            onClick={() => navigate("/login")}
            className="flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground transition-colors"
          >
            <ArrowLeft className="h-4 w-4" />
            Back to Sign In
          </button>
        </div>

        <div className="text-center space-y-2">
          <Shield className="h-8 w-8 text-primary mx-auto" />
          <h1 className="text-2xl font-bold">Harpers Preserve HOA</h1>
          <p className="text-sm text-muted-foreground">Tenant Registration</p>
        </div>

        {submitted ? (
          <div className="bg-card rounded-xl shadow-sm border p-10 flex flex-col items-center gap-4 text-center">
            <CheckCircle2 className="h-16 w-16 text-green-500" />
            <div>
              <p className="font-bold text-xl">Registration Submitted!</p>
              <p className="text-muted-foreground mt-2 max-w-sm mx-auto text-sm">
                Your tenant registration has been received and is pending review by HOA staff. You will be contacted once your lease has been verified and your access is approved.
              </p>
            </div>
          </div>
        ) : (
          <div className="bg-card rounded-xl shadow-sm border overflow-hidden">
            <div className="border-b px-6 py-5">
              <h2 className="font-semibold text-lg">Tenant Registration</h2>
              <p className="text-sm text-muted-foreground mt-0.5">
                Submit your information and lease document to request community access as a tenant.
              </p>
            </div>

            <form onSubmit={handleSubmit} className="px-6 py-6 space-y-6">

              <div className="space-y-4">
                <div>
                  <h3 className="font-semibold text-sm uppercase tracking-wide text-muted-foreground">Tenant Information</h3>
                  <Separator className="mt-1.5" />
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <Field
                    id="firstName" label="First Name" required placeholder="Jane"
                    value={firstName} onChange={(v) => setFirstName(toTitleCase(v))}
                    disabled={submitting} autoFocus
                  />
                  <Field
                    id="lastName" label="Last Name" required placeholder="Smith"
                    value={lastName} onChange={(v) => setLastName(toTitleCase(v))}
                    disabled={submitting}
                  />
                </div>
                <Field
                  id="address" label="Contact / Mailing Address" required
                  placeholder="123 Harpers Preserve Blvd, Unit 4B"
                  value={address} onChange={(v) => setAddress(toTitleCase(v))}
                  disabled={submitting}
                />
                <Field
                  id="propertyAddress" label="Rented Property Address (if different from above)"
                  placeholder="456 Harpers Preserve Dr, Unit 2A"
                  value={propertyAddress} onChange={(v) => setPropertyAddress(toTitleCase(v))}
                  disabled={submitting}
                />
                <div className="grid grid-cols-2 gap-4">
                  <Field
                    id="email" label="Email" required type="email" placeholder="jane@example.com"
                    value={email} onChange={setEmail}
                    disabled={submitting} autoComplete="email"
                  />
                  <Field
                    id="phone" label="Phone Number" required type="tel" placeholder="(555) 000-0000"
                    value={phone} onChange={setPhone}
                    disabled={submitting} autoComplete="tel"
                  />
                </div>
              </div>

              <div className="space-y-4">
                <div>
                  <h3 className="font-semibold text-sm uppercase tracking-wide text-muted-foreground">
                    Landlord / Lease Information{" "}
                    <span className="normal-case font-normal text-xs">(optional)</span>
                  </h3>
                  <Separator className="mt-1.5" />
                </div>
                <Field
                  id="landlordName" label="Landlord Name" placeholder="John Doe"
                  value={landlordName} onChange={(v) => setLandlordName(toTitleCase(v))}
                  disabled={submitting}
                />
                <div className="grid grid-cols-2 gap-4">
                  <Field
                    id="landlordPhone" label="Landlord Phone" type="tel" placeholder="(555) 000-0000"
                    value={landlordPhone} onChange={setLandlordPhone}
                    disabled={submitting}
                  />
                  <Field
                    id="landlordEmail" label="Landlord Email" type="email" placeholder="landlord@example.com"
                    value={landlordEmail} onChange={setLandlordEmail}
                    disabled={submitting}
                  />
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <Field
                    id="leaseStart" label="Lease Start Date" type="date"
                    value={leaseStart} onChange={setLeaseStart}
                    disabled={submitting}
                  />
                  <Field
                    id="leaseEnd" label="Lease End Date" type="date"
                    value={leaseEnd} onChange={setLeaseEnd}
                    disabled={submitting}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="notes">Additional Notes</Label>
                  <textarea
                    id="notes"
                    placeholder="Any additional information..."
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    disabled={submitting}
                    rows={3}
                    className="flex w-full rounded-md border border-input bg-background px-3 py-2 text-sm shadow-sm placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 resize-none"
                  />
                </div>
              </div>

              <div className="space-y-4">
                <div>
                  <h3 className="font-semibold text-sm uppercase tracking-wide text-muted-foreground">
                    Lease Document
                  </h3>
                  <Separator className="mt-1.5" />
                </div>
                <div className="space-y-2">
                  <Label>
                    Upload Lease Agreement{" "}
                    <span className="normal-case font-normal text-xs text-muted-foreground">(PDF or image, max 10 MB)</span>
                  </Label>
                  {leaseFile ? (
                    <div className="flex items-center gap-2 rounded-md border border-input bg-muted/40 px-3 py-2 text-sm">
                      <Paperclip className="h-4 w-4 text-muted-foreground shrink-0" />
                      <span className="flex-1 truncate text-foreground">{leaseFile.name}</span>
                      <span className="text-xs text-muted-foreground whitespace-nowrap">
                        {(leaseFile.size / 1024).toFixed(0)} KB
                      </span>
                      <button
                        type="button"
                        onClick={removeFile}
                        disabled={submitting}
                        className="ml-1 text-muted-foreground hover:text-foreground"
                        aria-label="Remove file"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </div>
                  ) : (
                    <label
                      htmlFor="leaseDocument"
                      className="flex cursor-pointer items-center gap-2 rounded-md border border-dashed border-input bg-muted/20 px-4 py-4 text-sm text-muted-foreground hover:bg-muted/40 transition-colors"
                    >
                      <Paperclip className="h-4 w-4 shrink-0" />
                      <span>Click to attach your lease agreement</span>
                      <input
                        ref={fileInputRef}
                        id="leaseDocument"
                        type="file"
                        accept=".pdf,.jpg,.jpeg,.png,.webp,.gif"
                        onChange={handleFileChange}
                        disabled={submitting}
                        className="sr-only"
                      />
                    </label>
                  )}
                  <p className="text-xs text-muted-foreground">
                    Uploading your lease helps staff verify your tenancy and approve your access request faster.
                  </p>
                </div>
              </div>

              {error && (
                <div className="rounded-md bg-destructive/10 border border-destructive/20 px-4 py-3 text-sm text-destructive">
                  {error}
                </div>
              )}

              <Button type="submit" className="w-full" disabled={submitting}>
                {submitting ? "Submitting…" : "Submit Tenant Registration"}
              </Button>
            </form>
          </div>
        )}
      </div>
    </div>
  );
}
