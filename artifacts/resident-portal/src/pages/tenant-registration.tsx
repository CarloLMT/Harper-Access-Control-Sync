import { useState } from "react";
import { useLocation } from "wouter";
import { Shield, CheckCircle2, ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";

const toTitleCase = (val: string) =>
  val.replace(/(?:^|\s)\S/g, (c) => c.toUpperCase());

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

    setSubmitting(true);
    try {
      const res = await fetch("/api/auth/tenants/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          firstName: firstName.trim(),
          lastName: lastName.trim(),
          address: address.trim(),
          propertyAddress: propertyAddress.trim() || undefined,
          email: email.trim(),
          phone: phone.trim(),
          landlordName: landlordName.trim() || undefined,
          landlordPhone: landlordPhone.trim() || undefined,
          landlordEmail: landlordEmail.trim() || undefined,
          leaseStart: leaseStart.trim() || undefined,
          leaseEnd: leaseEnd.trim() || undefined,
          notes: notes.trim() || undefined,
        }),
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
                Your tenant registration has been received. Our staff will review your information and contact you to complete your community access setup.
              </p>
            </div>
          </div>
        ) : (
          <div className="bg-card rounded-xl shadow-sm border overflow-hidden">
            <div className="border-b px-6 py-5">
              <h2 className="font-semibold text-lg">Tenant Registration</h2>
              <p className="text-sm text-muted-foreground mt-0.5">
                Submit your information to request community access as a tenant.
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
