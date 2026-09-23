import { useState } from "react";
import { Link } from "wouter";
import { Shield, ChevronLeft, Search, Car, Plus, Trash2, CheckCircle2, Loader2, X, Edit2, UserCheck, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

type Step = "lookup" | "disambiguate" | "confirm" | "edit";

interface MatchItem {
  id: number;
  maskedName: string;
}

interface VehicleView {
  id: number;
  licensePlate: string;
  state: string | null;
  make: string | null;
  model: string | null;
  color: string | null;
  year: string | null;
  isPrimary: boolean;
}

interface ResidentView {
  id: number;
  firstName: string;
  lastName: string;
  unitNumber: string | null;
  email: string | null;
  phone: string | null;
  secFirstName: string | null;
  secLastName: string | null;
  secEmail: string | null;
  secPhone: string | null;
  vehicles: VehicleView[];
}

function Field({
  id, label, type = "text", placeholder, value, onChange, disabled,
}: {
  id: string; label: string; type?: string;
  placeholder?: string; value: string; onChange: (v: string) => void;
  disabled?: boolean;
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id} type={type} placeholder={placeholder} value={value}
        onChange={(e) => onChange(e.target.value)}
        disabled={disabled} className="h-9"
      />
    </div>
  );
}

function SectionTitle({ children }: { children: React.ReactNode }) {
  return <h3 className="text-sm font-semibold text-foreground mt-6 mb-3 border-b pb-1.5">{children}</h3>;
}

const STEP_LABELS: Record<Step, string> = {
  lookup: "Find record",
  disambiguate: "Select resident",
  confirm: "Confirm identity",
  edit: "Update info",
};

function StepBar({ step }: { step: Step }) {
  const steps: Step[] = ["lookup", "disambiguate", "confirm", "edit"];
  const current = steps.indexOf(step);
  return (
    <div className="bg-white border-b">
      <div className="max-w-2xl mx-auto px-4 py-2.5 flex items-center gap-2 text-xs text-muted-foreground overflow-x-auto">
        {steps.map((s, i) => (
          <>
            {i > 0 && <span key={`sep-${i}`}>›</span>}
            <span
              key={s}
              className={cn(
                "font-medium whitespace-nowrap",
                i < current && "text-green-600",
                i === current && "text-blue-700",
              )}
            >
              {i + 1}. {STEP_LABELS[s]}
            </span>
          </>
        ))}
      </div>
    </div>
  );
}

export default function ResidentPortal() {
  const [step, setStep] = useState<Step>("lookup");
  const [token, setToken] = useState<string>("");
  const [resident, setResident] = useState<ResidentView | null>(null);

  // Lookup state
  const [lookupEmail, setLookupEmail] = useState("");
  const [lookupPhone, setLookupPhone] = useState("");
  const [lookupLastName, setLookupLastName] = useState("");
  const [lookupError, setLookupError] = useState("");
  const [lookupLoading, setLookupLoading] = useState(false);

  // Disambiguation state
  const [matches, setMatches] = useState<MatchItem[]>([]);
  const [selectingId, setSelectingId] = useState<number | null>(null);

  // Edit contact state
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [secFirstName, setSecFirstName] = useState("");
  const [secLastName, setSecLastName] = useState("");
  const [secEmail, setSecEmail] = useState("");
  const [secPhone, setSecPhone] = useState("");
  const [contactSaving, setContactSaving] = useState(false);
  const [contactSaved, setContactSaved] = useState(false);
  const [contactError, setContactError] = useState("");

  // Vehicle state
  const [showAddVehicle, setShowAddVehicle] = useState(false);
  const [vPlate, setVPlate] = useState("");
  const [vState, setVState] = useState("");
  const [vMake, setVMake] = useState("");
  const [vModel, setVModel] = useState("");
  const [vColor, setVColor] = useState("");
  const [vYear, setVYear] = useState("");
  const [vehicleSaving, setVehicleSaving] = useState(false);
  const [vehicleError, setVehicleError] = useState("");
  const [removingId, setRemovingId] = useState<number | null>(null);

  function reset() {
    setStep("lookup");
    setResident(null);
    setToken("");
    setMatches([]);
    setLookupError("");
    setContactError("");
    setVehicleError("");
    setShowAddVehicle(false);
    setLookupEmail("");
    setLookupPhone("");
    setLookupLastName("");
  }

  function populateEdit(r: ResidentView) {
    setEmail(r.email ?? "");
    setPhone(r.phone ?? "");
    setSecFirstName(r.secFirstName ?? "");
    setSecLastName(r.secLastName ?? "");
    setSecEmail(r.secEmail ?? "");
    setSecPhone(r.secPhone ?? "");
  }

  // Calls /portal/lookup. On 300 (multiple matches), shows disambiguation step.
  // On success, stores token + resident and moves to confirm step.
  async function doLookup(selectedId?: number) {
    setLookupError("");
    setLookupLoading(true);
    try {
      const body: Record<string, unknown> = {
        email: lookupEmail.trim(),
        phone: lookupPhone.trim(),
        lastName: lookupLastName.trim(),
      };
      if (selectedId !== undefined) body.selectedId = selectedId;

      const res = await fetch(`${BASE}/api/portal/lookup`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json();

      if (res.status === 300) {
        // Multiple matches — show disambiguation
        setMatches(data.matches ?? []);
        setStep("disambiguate");
        return;
      }

      if (!res.ok) {
        setLookupError(data.error ?? "Something went wrong. Please try again.");
        if (step === "disambiguate") setStep("lookup");
        return;
      }

      setToken(data.token);
      setResident(data.resident);
      populateEdit(data.resident);
      setStep("confirm");
    } catch {
      setLookupError("Network error. Please check your connection and try again.");
    } finally {
      setLookupLoading(false);
    }
  }

  async function handleLookup(e: React.FormEvent) {
    e.preventDefault();
    if (!lookupEmail.trim() || !lookupPhone.trim() || !lookupLastName.trim()) return;
    await doLookup();
  }

  async function handleSelectResident(id: number) {
    setSelectingId(id);
    await doLookup(id);
    setSelectingId(null);
  }

  async function handleSaveContact(e: React.FormEvent) {
    e.preventDefault();
    if (!resident) return;
    setContactSaving(true);
    setContactError("");
    setContactSaved(false);
    try {
      const res = await fetch(`${BASE}/api/portal/${resident.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "X-Portal-Token": token },
        body: JSON.stringify({
          email: email || null,
          phone: phone || null,
          secFirstName: secFirstName || null,
          secLastName: secLastName || null,
          secEmail: secEmail || null,
          secPhone: secPhone || null,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setContactError(data.error ?? "Failed to save. Please try again.");
        return;
      }
      setResident(data);
      setContactSaved(true);
      setTimeout(() => setContactSaved(false), 3000);
    } catch {
      setContactError("Network error. Please try again.");
    } finally {
      setContactSaving(false);
    }
  }

  async function handleAddVehicle(e: React.FormEvent) {
    e.preventDefault();
    if (!resident || !vPlate.trim()) return;
    setVehicleSaving(true);
    setVehicleError("");
    try {
      const res = await fetch(`${BASE}/api/portal/${resident.id}/vehicles`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Portal-Token": token },
        body: JSON.stringify({
          licensePlate: vPlate.replace(/[\s-]+/g, "").toUpperCase(),
          state: vState || null,
          make: vMake || null,
          model: vModel || null,
          color: vColor || null,
          year: vYear || null,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setVehicleError(data.error ?? "Failed to add vehicle. Please try again.");
        return;
      }
      setResident((r) => r ? { ...r, vehicles: [...r.vehicles, data] } : r);
      setVPlate(""); setVState(""); setVMake(""); setVModel(""); setVColor(""); setVYear("");
      setShowAddVehicle(false);
    } catch {
      setVehicleError("Network error. Please try again.");
    } finally {
      setVehicleSaving(false);
    }
  }

  async function handleRemoveVehicle(vehicleId: number) {
    if (!resident) return;
    setRemovingId(vehicleId);
    try {
      const res = await fetch(`${BASE}/api/portal/${resident.id}/vehicles/${vehicleId}`, {
        method: "DELETE",
        headers: { "X-Portal-Token": token },
      });
      if (res.ok) {
        setResident((r) => r ? { ...r, vehicles: r.vehicles.filter((v) => v.id !== vehicleId) } : r);
      }
    } catch {
      // silently ignore
    } finally {
      setRemovingId(null);
    }
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 to-slate-100 flex flex-col">
      <header className="bg-white border-b shadow-sm">
        <div className="max-w-2xl mx-auto px-3 py-3 sm:px-4 sm:py-4 flex items-center gap-3">
          <div className="p-2 bg-blue-100 rounded-lg">
            <Shield className="h-5 w-5 text-blue-700" />
          </div>
          <div className="flex-1 min-w-0">
            <h1 className="font-semibold text-base leading-tight">Harpers Preserve HOA</h1>
            <p className="text-xs text-muted-foreground">Resident Self-Service</p>
          </div>
          <Link href="/login" className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors shrink-0">
            <ChevronLeft className="h-3.5 w-3.5" />
            Staff login
          </Link>
        </div>
      </header>

      {step !== "lookup" && <StepBar step={step} />}

      <main className="flex-1 flex items-start justify-center px-3 py-6 sm:px-4 sm:py-10 overflow-x-hidden">
        <div className="w-full max-w-xl">

          {/* ── Step 1: Lookup ── */}
          {step === "lookup" && (
            <div className="space-y-6">
              <div>
                <h2 className="text-2xl font-bold tracking-tight">Update Your Information</h2>
                <p className="text-muted-foreground text-sm mt-1">
                  Enter your email address, phone number, and last name on file to find your record. You'll be able to update your contact info and manage your vehicles.
                </p>
              </div>

              <form onSubmit={handleLookup} className="bg-white rounded-xl border shadow-sm p-4 sm:p-6 space-y-4">
                <Field
                  id="lookupEmail" label="Email Address" type="email"
                  value={lookupEmail} onChange={setLookupEmail}
                  disabled={lookupLoading}
                />
                <Field
                  id="lookupPhone" label="Phone Number"
                  value={lookupPhone} onChange={setLookupPhone}
                  disabled={lookupLoading}
                />
                <Field
                  id="lookupLastName" label="Last Name"
                  value={lookupLastName} onChange={setLookupLastName}
                  disabled={lookupLoading}
                />

                {lookupError && (
                  <div className="rounded-lg bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700 flex items-start gap-2">
                    <X className="h-4 w-4 shrink-0 mt-0.5" />
                    {lookupError}
                  </div>
                )}

                <Button type="submit" className="w-full" disabled={lookupLoading || !lookupEmail.trim() || !lookupPhone.trim() || !lookupLastName.trim()}>
                  {lookupLoading ? (
                    <><Loader2 className="h-4 w-4 mr-2 animate-spin" />Looking up…</>
                  ) : (
                    <><Search className="h-4 w-4 mr-2" />Find My Record</>
                  )}
                </Button>
              </form>

              <p className="text-center text-xs text-muted-foreground">
                Can't find your record? Contact the HOA office for assistance.
              </p>
            </div>
          )}

          {/* ── Step 2: Disambiguate (multiple residents share same email + phone) ── */}
          {step === "disambiguate" && (
            <div className="space-y-6">
              <div>
                <h2 className="text-2xl font-bold tracking-tight">Which one are you?</h2>
                <p className="text-muted-foreground text-sm mt-1">
                  We found multiple residents matching that contact information. Please select the one that's you.
                </p>
              </div>

              <div className="bg-white rounded-xl border shadow-sm divide-y">
                <div className="px-6 py-4 flex items-center gap-3">
                  <Users className="h-5 w-5 text-blue-600 shrink-0" />
                  <p className="text-sm font-medium text-muted-foreground">Select your name from the list below</p>
                </div>
                {matches.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => handleSelectResident(m.id)}
                    disabled={lookupLoading}
                    className="w-full px-6 py-4 flex items-center justify-between text-left hover:bg-slate-50 transition-colors disabled:opacity-50"
                  >
                    <span className="font-medium">{m.maskedName}</span>
                    {selectingId === m.id
                      ? <Loader2 className="h-4 w-4 animate-spin text-blue-600" />
                      : <ChevronLeft className="h-4 w-4 rotate-180 text-muted-foreground" />}
                  </button>
                ))}
              </div>

              {lookupError && (
                <div className="rounded-lg bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700 flex items-start gap-2">
                  <X className="h-4 w-4 shrink-0 mt-0.5" />
                  {lookupError}
                </div>
              )}

              <div className="text-center">
                <button type="button" onClick={reset} className="text-xs text-muted-foreground hover:text-foreground underline underline-offset-2">
                  Start over
                </button>
              </div>
            </div>
          )}

          {/* ── Step 3: Confirm identity ── */}
          {step === "confirm" && resident && (
            <div className="space-y-6">
              <div>
                <h2 className="text-2xl font-bold tracking-tight">Is this you?</h2>
                <p className="text-muted-foreground text-sm mt-1">
                  We found the record below. Please confirm it's yours before making any changes.
                </p>
              </div>

              <div className="bg-white rounded-xl border shadow-sm divide-y">
                <div className="px-6 py-5 flex items-center gap-4">
                  <div className="p-3 bg-blue-50 rounded-full">
                    <UserCheck className="h-6 w-6 text-blue-600" />
                  </div>
                  <div>
                    <p className="text-lg font-semibold">{resident.firstName} {resident.lastName}</p>
                    <p className="text-sm text-muted-foreground">Unit {resident.unitNumber ?? "—"}</p>
                  </div>
                </div>

                <div className="px-4 sm:px-6 py-4 grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2 text-sm">
                  <div>
                    <span className="text-muted-foreground text-xs uppercase tracking-wide">Email</span>
                    <p className="mt-0.5 font-medium">{resident.email || <span className="text-muted-foreground italic">Not on file</span>}</p>
                  </div>
                  <div>
                    <span className="text-muted-foreground text-xs uppercase tracking-wide">Phone</span>
                    <p className="mt-0.5 font-medium">{resident.phone || <span className="text-muted-foreground italic">Not on file</span>}</p>
                  </div>
                  <div className="sm:col-span-2 mt-1">
                    <span className="text-muted-foreground text-xs uppercase tracking-wide">Vehicles on file</span>
                    <p className="mt-0.5 font-medium">
                      {resident.vehicles.length === 0
                        ? <span className="text-muted-foreground italic">None</span>
                        : resident.vehicles.map((v) => v.licensePlate).join(", ")}
                    </p>
                  </div>
                </div>

                <div className="px-4 sm:px-6 py-4 flex flex-col sm:flex-row gap-3">
                  <Button className="flex-1" onClick={() => setStep("edit")}>
                    <CheckCircle2 className="h-4 w-4 mr-2" />
                    Yes, that's me — Continue
                  </Button>
                  <Button variant="outline" onClick={reset} className="w-full sm:w-auto">
                    Not me
                  </Button>
                </div>
              </div>

              <p className="text-center text-xs text-muted-foreground">
                Don't recognize this record? Contact the HOA office.
              </p>
            </div>
          )}

          {/* ── Step 4: Edit ── */}
          {step === "edit" && resident && (
            <div className="space-y-4">
              <div className="bg-blue-50 border border-blue-200 rounded-xl px-4 sm:px-5 py-3 flex flex-wrap items-center gap-3">
                <Edit2 className="h-4 w-4 text-blue-700 shrink-0" />
                <div className="flex-1 text-sm">
                  <span className="font-semibold">{resident.firstName} {resident.lastName}</span>
                  <span className="text-muted-foreground ml-2">· Unit {resident.unitNumber ?? "—"}</span>
                </div>
                <button type="button" onClick={reset} className="text-xs text-blue-600 hover:text-blue-800 underline underline-offset-2">
                  Start over
                </button>
              </div>

              {/* Contact info */}
              <div className="bg-white rounded-xl border shadow-sm p-4 sm:p-6">
                <h2 className="text-base font-semibold mb-1">Contact Information</h2>
                <p className="text-xs text-muted-foreground mb-4">Updates apply immediately.</p>

                <form onSubmit={handleSaveContact} className="space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <Field id="email" label="Email" type="email" placeholder="email@example.com"
                      value={email} onChange={setEmail} disabled={contactSaving} />
                    <Field id="phone" label="Phone" placeholder="(555) 000-0000"
                      value={phone} onChange={setPhone} disabled={contactSaving} />
                  </div>

                  <SectionTitle>Secondary Contact (optional)</SectionTitle>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <Field id="secFirstName" label="First Name"
                      value={secFirstName} onChange={setSecFirstName} disabled={contactSaving} />
                    <Field id="secLastName" label="Last Name"
                      value={secLastName} onChange={setSecLastName} disabled={contactSaving} />
                    <Field id="secEmail" label="Email" type="email"
                      value={secEmail} onChange={setSecEmail} disabled={contactSaving} />
                    <Field id="secPhone" label="Phone"
                      value={secPhone} onChange={setSecPhone} disabled={contactSaving} />
                  </div>

                  {contactError && (
                    <div className="rounded-lg bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700 flex items-start gap-2">
                      <X className="h-4 w-4 shrink-0 mt-0.5" />
                      {contactError}
                    </div>
                  )}
                  {contactSaved && (
                    <div className="rounded-lg bg-green-50 border border-green-200 px-4 py-3 text-sm text-green-700 flex items-center gap-2">
                      <CheckCircle2 className="h-4 w-4" />
                      Contact information saved.
                    </div>
                  )}

                  <Button type="submit" disabled={contactSaving} className="w-full sm:w-auto">
                    {contactSaving ? <><Loader2 className="h-4 w-4 mr-2 animate-spin" />Saving…</> : "Save Contact Info"}
                  </Button>
                </form>
              </div>

              {/* Vehicles */}
              <div className="bg-white rounded-xl border shadow-sm p-4 sm:p-6">
                <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
                  <div>
                    <h2 className="text-base font-semibold">Vehicles</h2>
                    <p className="text-xs text-muted-foreground mt-0.5">Your registered vehicles on file.</p>
                  </div>
                  {!showAddVehicle && (
                    <Button variant="outline" size="sm" onClick={() => setShowAddVehicle(true)}>
                      <Plus className="h-4 w-4 mr-1.5" />Add Vehicle
                    </Button>
                  )}
                </div>

                <div className="space-y-2">
                  {resident.vehicles.length === 0 && !showAddVehicle && (
                    <p className="text-sm text-muted-foreground py-3 text-center border rounded-lg border-dashed">
                      No vehicles on file. Add one below.
                    </p>
                  )}
                  {resident.vehicles.map((v) => (
                    <div
                      key={v.id}
                      className={cn(
                        "flex flex-wrap items-center gap-3 px-3 sm:px-4 py-3 rounded-lg border bg-slate-50",
                        removingId === v.id && "opacity-50",
                      )}
                    >
                      <Car className="h-4 w-4 text-muted-foreground shrink-0" />
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium">{v.licensePlate}{v.state ? ` · ${v.state}` : ""}</p>
                        <p className="text-xs text-muted-foreground">
                          {[v.year, v.make, v.model, v.color].filter(Boolean).join(" ") || "No details"}
                        </p>
                      </div>
                      {v.isPrimary && (
                        <span className="text-xs px-2 py-0.5 rounded-full bg-blue-100 text-blue-700 font-medium shrink-0">Primary</span>
                      )}
                      <button
                        type="button"
                        onClick={() => handleRemoveVehicle(v.id)}
                        disabled={removingId === v.id}
                        className="p-1.5 rounded-md text-muted-foreground hover:text-red-600 hover:bg-red-50 transition-colors disabled:opacity-50"
                        aria-label="Remove vehicle"
                      >
                        {removingId === v.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                      </button>
                    </div>
                  ))}
                </div>

                {showAddVehicle && (
                  <form onSubmit={handleAddVehicle} className="mt-4 pt-4 border-t space-y-3">
                    <p className="text-sm font-medium">New Vehicle</p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="sm:col-span-2">
                        <Field id="vPlate" label="License Plate *" placeholder="ABC1234"
                          value={vPlate} onChange={(v) => setVPlate(v.replace(/[\s-]+/g, "").toUpperCase())} disabled={vehicleSaving} />
                      </div>
                      <Field id="vState" label="State" placeholder="TX"
                        value={vState} onChange={setVState} disabled={vehicleSaving} />
                      <Field id="vYear" label="Year" placeholder="2020"
                        value={vYear} onChange={setVYear} disabled={vehicleSaving} />
                      <Field id="vMake" label="Make" placeholder="Toyota"
                        value={vMake} onChange={setVMake} disabled={vehicleSaving} />
                      <Field id="vModel" label="Model" placeholder="Camry"
                        value={vModel} onChange={setVModel} disabled={vehicleSaving} />
                      <div className="sm:col-span-2">
                        <Field id="vColor" label="Color" placeholder="White"
                          value={vColor} onChange={setVColor} disabled={vehicleSaving} />
                      </div>
                    </div>

                    {vehicleError && (
                      <div className="rounded-lg bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700 flex items-start gap-2">
                        <X className="h-4 w-4 shrink-0 mt-0.5" />
                        {vehicleError}
                      </div>
                    )}

                    <div className="flex flex-wrap gap-2">
                      <Button type="submit" size="sm" disabled={vehicleSaving || !vPlate.trim()}>
                        {vehicleSaving ? <><Loader2 className="h-4 w-4 mr-1.5 animate-spin" />Adding…</> : "Add Vehicle"}
                      </Button>
                      <Button
                        type="button" variant="ghost" size="sm"
                        onClick={() => { setShowAddVehicle(false); setVehicleError(""); }}
                        disabled={vehicleSaving}
                      >
                        Cancel
                      </Button>
                    </div>
                  </form>
                )}
              </div>

              <p className="text-center text-xs text-muted-foreground pb-6">
                Session expires in 30 minutes. Questions? Contact the HOA office.
              </p>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
