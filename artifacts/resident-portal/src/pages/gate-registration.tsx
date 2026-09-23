import { useState } from "react";
import { useLocation } from "wouter";
import { Shield, CheckCircle2, Plus, Trash2, Car, Waves } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { ezTagToWiegand26Hex } from "@/lib/wiegand";
import { isResidentIdentityConflict, RegistrationError } from "@/components/registration-error";

interface VehicleEntry {
  year: string;
  make: string;
  model: string;
  color: string;
  licensePlate: string;
  rfidTag: string;
  tollTagNumber: string;
}

const emptyVehicle = (): VehicleEntry => ({
  year: "", make: "", model: "", color: "", licensePlate: "", rfidTag: "", tollTagNumber: "",
});

function Field({
  id, label, required, type = "text", placeholder, value, onChange, disabled, autoFocus, autoComplete,
}: {
  id: string; label: string; required?: boolean; type?: string;
  placeholder?: string; value: string; onChange: (v: string) => void;
  disabled?: boolean; autoFocus?: boolean; autoComplete?: string;
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>
        {label}{required && <span className="text-destructive ml-0.5">*</span>}
      </Label>
      <Input
        id={id} type={type} placeholder={placeholder} value={value}
        onChange={(e) => onChange(e.target.value)}
        disabled={disabled} autoFocus={autoFocus} autoComplete={autoComplete}
      />
    </div>
  );
}

export default function GateRegistration() {
  const [, navigate] = useLocation();

  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [address, setAddress] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");

  const [secFirstName, setSecFirstName] = useState("");
  const [secLastName, setSecLastName] = useState("");
  const [secAddress, setSecAddress] = useState("");
  const [secEmail, setSecEmail] = useState("");
  const [secPhone, setSecPhone] = useState("");

  const [vehicles, setVehicles] = useState<VehicleEntry[]>([emptyVehicle()]);

  const [error, setError] = useState("");
  const [identityConflict, setIdentityConflict] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState(false);

  function updateVehicle(index: number, field: keyof VehicleEntry, value: string) {
    setVehicles((prev) => prev.map((v, i) => i === index ? { ...v, [field]: value } : v));
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setIdentityConflict(false);
    if (!firstName.trim() || !lastName.trim() || !address.trim() || !email.trim() || !phone.trim()) {
      setError("Please fill in all required fields.");
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setError("Please enter a valid email address.");
      return;
    }
    setSubmitting(true);
    setError("");
    try {
      const validVehicles = vehicles.filter((v) => v.licensePlate.trim());
      const secondaryContact = (secFirstName || secLastName || secEmail)
        ? { firstName: secFirstName, lastName: secLastName, address: secAddress, email: secEmail, phone: secPhone }
        : undefined;

      const res = await fetch("/api/auth/residents/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          firstName: firstName.trim(),
          lastName: lastName.trim(),
          address: address.trim(),
          email: email.trim(),
          phone: phone.trim(),
          secondaryContact,
          vehicles: validVehicles,
        }),
      });
      if (!res.ok) {
        const data = (await res.json()) as { code?: string; error?: string };
        setIdentityConflict(isResidentIdentityConflict(data.code));
        setError(data.error ?? "Registration failed. Please try again.");
        return;
      }
      setDone(true);
    } catch {
      setError("Registration failed. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen flex items-start justify-center bg-muted/40 px-3 py-6 sm:p-4 sm:pt-8 overflow-x-hidden">
      <div className="w-full max-w-2xl space-y-6">

        {/* Branding */}
        <div className="text-center space-y-2">
          <Shield className="h-8 w-8 text-primary mx-auto" />
          <h1 className="text-2xl font-bold">Harpers Preserve HOA</h1>
          <p className="text-sm text-muted-foreground">Gate Access Registration</p>
        </div>

        {/* Quick nav to pool registration */}
        <div className="flex justify-center">
          <button
            type="button"
            onClick={() => navigate("/pool-registration")}
            className="flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground transition-colors"
          >
            <Waves className="h-3.5 w-3.5" />
            Also need pool access? Register here →
          </button>
        </div>

        {done ? (
          <div className="bg-card rounded-xl shadow-sm border p-6 sm:p-10 flex flex-col items-center gap-4 text-center">
            <CheckCircle2 className="h-14 w-14 text-green-500" />
            <div>
              <p className="font-bold text-xl">Registration Submitted!</p>
              <p className="text-muted-foreground mt-2 max-w-sm mx-auto text-sm">
                Our staff will review your information and contact you to complete your community access setup.
              </p>
            </div>
            <Button
              className="gap-2 bg-blue-600 hover:bg-blue-700 text-white"
              onClick={() => navigate("/pool-registration")}
            >
              <Waves className="h-4 w-4" />
              Also Register for Pool Access
            </Button>
          </div>
        ) : (
          <div className="bg-card rounded-xl shadow-sm border overflow-hidden">
            <div className="border-b px-4 py-4 sm:px-6 sm:py-5">
              <h2 className="font-semibold text-lg">Gate Access Registration Form</h2>
              <p className="text-sm text-muted-foreground mt-0.5">
                Submit your information to request gate access. Our staff will review and contact you.
              </p>
            </div>

            <form onSubmit={handleSubmit} className="px-4 py-5 sm:px-6 sm:py-6 space-y-6">

              {/* Primary Resident */}
              <div className="space-y-4">
                <div>
                  <h3 className="font-semibold text-sm uppercase tracking-wide text-muted-foreground">Primary Resident</h3>
                  <Separator className="mt-1.5" />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <Field id="firstName" label="First Name" required placeholder="Jane"
                    value={firstName} onChange={setFirstName} disabled={submitting} autoFocus />
                  <Field id="lastName" label="Last Name" required placeholder="Smith"
                    value={lastName} onChange={setLastName} disabled={submitting} />
                </div>
                <Field id="address" label="Address" required placeholder="123 Harpers Preserve Blvd"
                  value={address} onChange={setAddress} disabled={submitting} />
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <Field id="email" label="Email" required type="email" placeholder="jane@example.com"
                    value={email} onChange={setEmail} disabled={submitting} autoComplete="email" />
                  <Field id="phone" label="Phone Number" required type="tel" placeholder="(555) 000-0000"
                    value={phone} onChange={setPhone} disabled={submitting} autoComplete="tel" />
                </div>
              </div>

              {/* Secondary Contact */}
              <div className="space-y-4">
                <div>
                  <h3 className="font-semibold text-sm uppercase tracking-wide text-muted-foreground">
                    Secondary Contact <span className="normal-case font-normal text-xs">(optional)</span>
                  </h3>
                  <Separator className="mt-1.5" />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <Field id="secFirstName" label="First Name" placeholder="John"
                    value={secFirstName} onChange={setSecFirstName} disabled={submitting} />
                  <Field id="secLastName" label="Last Name" placeholder="Smith"
                    value={secLastName} onChange={setSecLastName} disabled={submitting} />
                </div>
                <Field id="secAddress" label="Address" placeholder="Same or different address"
                  value={secAddress} onChange={setSecAddress} disabled={submitting} />
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <Field id="secEmail" label="Email" type="email" placeholder="john@example.com"
                    value={secEmail} onChange={setSecEmail} disabled={submitting} />
                  <Field id="secPhone" label="Phone Number" type="tel" placeholder="(555) 000-0000"
                    value={secPhone} onChange={setSecPhone} disabled={submitting} />
                </div>
              </div>

              {/* Vehicles */}
              <div className="space-y-4">
                <div>
                  <h3 className="font-semibold text-sm uppercase tracking-wide text-muted-foreground">
                    Vehicle Information <span className="normal-case font-normal text-xs">(optional)</span>
                  </h3>
                  <Separator className="mt-1.5" />
                </div>

                {vehicles.map((v, i) => (
                  <div key={i} className="border rounded-lg p-3 sm:p-4 space-y-3 bg-muted/20 min-w-0">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2 text-sm font-medium text-muted-foreground">
                        <Car className="w-4 h-4" />
                        Vehicle {i + 1}
                      </div>
                      {vehicles.length > 1 && (
                        <button type="button"
                          onClick={() => setVehicles((prev) => prev.filter((_, idx) => idx !== i))}
                          className="text-muted-foreground hover:text-destructive transition-colors">
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div className="space-y-1.5">
                        <Label htmlFor={`vYear${i}`}>Year</Label>
                        <Input id={`vYear${i}`} placeholder="2022" value={v.year}
                          onChange={(e) => updateVehicle(i, "year", e.target.value)} disabled={submitting} />
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor={`vMake${i}`}>Make</Label>
                        <Input id={`vMake${i}`} placeholder="Toyota" value={v.make}
                          onChange={(e) => updateVehicle(i, "make", e.target.value)} disabled={submitting} />
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor={`vModel${i}`}>Model</Label>
                        <Input id={`vModel${i}`} placeholder="Camry" value={v.model}
                          onChange={(e) => updateVehicle(i, "model", e.target.value)} disabled={submitting} />
                      </div>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div className="space-y-1.5">
                        <Label htmlFor={`vColor${i}`}>Color</Label>
                        <Input id={`vColor${i}`} placeholder="Silver" value={v.color}
                          onChange={(e) => updateVehicle(i, "color", e.target.value)} disabled={submitting} />
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor={`vPlate${i}`}>License Plate</Label>
                        <Input id={`vPlate${i}`} placeholder="ABC1234" value={v.licensePlate}
                          className="uppercase"
                          onChange={(e) => updateVehicle(i, "licensePlate", e.target.value.replace(/[\s-]+/g, "").toUpperCase())} disabled={submitting} />
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor={`vRfid${i}`}>Toll Tag / EZ-Tag #</Label>
                        <Input id={`vRfid${i}`} placeholder="e.g. HCTR11342201" value={v.rfidTag}
                          onChange={(e) => updateVehicle(i, "rfidTag", e.target.value)} disabled={submitting} />
                        {(() => {
                          const hex = ezTagToWiegand26Hex(v.rfidTag);
                          return hex ? (
                            <p className="text-xs text-muted-foreground font-mono">
                              Wiegand&nbsp;26-bit: <span className="text-foreground font-semibold">{hex}</span>
                            </p>
                          ) : null;
                        })()}
                      </div>
                    </div>
                  </div>
                ))}

                <Button type="button" variant="outline" size="sm"
                  onClick={() => setVehicles((prev) => [...prev, emptyVehicle()])}
                  disabled={submitting} className="gap-2">
                  <Plus className="w-4 h-4" /> Add Another Vehicle
                </Button>
              </div>

              {error && <RegistrationError message={error} identityConflict={identityConflict} />}

              <Button type="submit" className="w-full" disabled={submitting}>
                {submitting ? "Submitting…" : "Submit Registration"}
              </Button>
            </form>
          </div>
        )}

        <p className="text-center text-xs text-muted-foreground pb-8">
          Harpers Preserve HOA — secure community access portal
        </p>
      </div>
    </div>
  );
}
