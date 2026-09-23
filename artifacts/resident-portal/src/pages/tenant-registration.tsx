import { useState, useRef, useCallback, useEffect } from "react";
import { useLocation } from "wouter";
import {
  Shield, CheckCircle2, Plus, Trash2, Car, Waves, ChevronRight, ArrowLeft, Paperclip, X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { cn } from "@/lib/utils";
import { ezTagToWiegand26Hex } from "@/lib/wiegand";
import { isResidentIdentityConflict, RegistrationError } from "@/components/registration-error";

type Step = "info" | "pool-rules" | "pool-waiver" | "pool" | "done";

interface VehicleEntry {
  year: string;
  make: string;
  model: string;
  color: string;
  licensePlate: string;
  rfidTag: string;
  nfcCard: string;
}

interface PoolPerson {
  name: string;
  relationship: string;
  age: string;
}

const toTitleCase = (val: string) =>
  val.replace(/(?:^|\s)\S/g, (c) => c.toUpperCase());

const emptyVehicle = (): VehicleEntry => ({
  year: "", make: "", model: "", color: "", licensePlate: "", rfidTag: "", nfcCard: "",
});

const emptyPerson = (): PoolPerson => ({ name: "", relationship: "", age: "" });

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const ALLOWED_TYPES = ["application/pdf", "image/jpeg", "image/png", "image/webp", "image/gif"];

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
        className="h-9"
      />
    </div>
  );
}

/* ── Signature Pad ───────────────────────────────────────────────────────────── */
function SignaturePad({ onSigned, onCleared, onDataURL }: {
  onSigned: () => void; onCleared: () => void; onDataURL?: (url: string) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const hasMark = useRef(false);

  const getPos = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = canvasRef.current!.getBoundingClientRect();
    const scaleX = canvasRef.current!.width / rect.width;
    const scaleY = canvasRef.current!.height / rect.height;
    return { x: (e.clientX - rect.left) * scaleX, y: (e.clientY - rect.top) * scaleY };
  };

  const onPointerDown = useCallback((e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.setPointerCapture(e.pointerId);
    const ctx = canvas.getContext("2d")!;
    ctx.beginPath();
    const { x, y } = getPos(e);
    ctx.moveTo(x, y);
    drawing.current = true;
  }, []);

  const onPointerMove = useCallback((e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawing.current) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d")!;
    ctx.lineWidth = 2; ctx.lineCap = "round"; ctx.strokeStyle = "#111827";
    const { x, y } = getPos(e);
    ctx.lineTo(x, y); ctx.stroke();
    if (!hasMark.current) { hasMark.current = true; onSigned(); }
  }, [onSigned]);

  const onPointerUp = useCallback(() => {
    drawing.current = false;
    if (hasMark.current && canvasRef.current && onDataURL) {
      onDataURL(canvasRef.current.toDataURL("image/png"));
    }
  }, [onDataURL]);

  const clear = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d")!;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    hasMark.current = false;
    onCleared();
  }, [onCleared]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d")!;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.strokeStyle = "#d1d5db"; ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(16, canvas.height - 20);
    ctx.lineTo(canvas.width - 16, canvas.height - 20);
    ctx.stroke();
  }, []);

  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between">
        <Label>Signature <span className="text-destructive">*</span></Label>
        <button type="button" onClick={clear}
          className="text-xs text-muted-foreground hover:text-foreground underline underline-offset-2">
          Clear
        </button>
      </div>
      <canvas
        ref={canvasRef} width={800} height={120}
        onPointerDown={onPointerDown} onPointerMove={onPointerMove}
        onPointerUp={onPointerUp} onPointerLeave={onPointerUp}
        className="w-full border rounded-md bg-white cursor-crosshair touch-none"
        style={{ height: "120px" }}
      />
      <p className="text-xs text-muted-foreground">Sign with your mouse or finger above</p>
    </div>
  );
}

/* ── Main Component ──────────────────────────────────────────────────────────── */
export default function TenantRegistration() {
  const [, navigate] = useLocation();
  const [step, setStep] = useState<Step>("info");

  /* ── Pool rules ─────────────────────────────────────────────────── */
  const [rulesInitials, setRulesInitials] = useState("");

  /* ── Pool waiver ────────────────────────────────────────────────── */
  const [waiverName, setWaiverName] = useState("");
  const [waiverDate, setWaiverDate] = useState(() => new Date().toISOString().split("T")[0]);
  const [waiverAddress, setWaiverAddress] = useState("");
  const [waiverMinorNames, setWaiverMinorNames] = useState("");
  const [waiverMinorRelationship, setWaiverMinorRelationship] = useState("");
  const [waiverWitnessName, setWaiverWitnessName] = useState("");
  const [waiverWitnessTitle, setWaiverWitnessTitle] = useState("");
  const [waiverInitials, setWaiverInitials] = useState("");
  const [waiverSigned, setWaiverSigned] = useState(false);
  const [waiverSignatureData, setWaiverSignatureData] = useState("");

  /* ── Step 1: Tenant Info ────────────────────────────────────────── */
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [address, setAddress] = useState("");
  const [propertyAddress, setPropertyAddress] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");

  const [secFirstName, setSecFirstName] = useState("");
  const [secLastName, setSecLastName] = useState("");
  const [secAddress, setSecAddress] = useState("");
  const [secSameAddress, setSecSameAddress] = useState(false);
  const [secEmail, setSecEmail] = useState("");
  const [secPhone, setSecPhone] = useState("");

  const [vehicles, setVehicles] = useState<VehicleEntry[]>([emptyVehicle()]);

  const [landlordName, setLandlordName] = useState("");
  const [landlordPhone, setLandlordPhone] = useState("");
  const [landlordEmail, setLandlordEmail] = useState("");
  const [leaseStart, setLeaseStart] = useState("");
  const [leaseEnd, setLeaseEnd] = useState("");
  const [notes, setNotes] = useState("");

  const [leaseFile, setLeaseFile] = useState<File | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [infoError, setInfoError] = useState("");
  const [infoIdentityConflict, setInfoIdentityConflict] = useState(false);
  const [infoSubmitting, setInfoSubmitting] = useState(false);

  function updateVehicle(index: number, field: keyof VehicleEntry, value: string) {
    setVehicles((prev) => prev.map((v, i) => i === index ? { ...v, [field]: value } : v));
  }

  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0] ?? null;
    if (!file) { setLeaseFile(null); return; }
    if (!ALLOWED_TYPES.includes(file.type)) {
      setInfoError("Only PDF, JPEG, PNG, WebP, or GIF files are accepted for the lease document.");
      e.target.value = "";
      return;
    }
    if (file.size > MAX_FILE_BYTES) {
      setInfoError("Lease document must be 10 MB or smaller.");
      e.target.value = "";
      return;
    }
    setInfoError("");
    setLeaseFile(file);
  }

  function removeFile() {
    setLeaseFile(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
  }

  async function handleInfoSubmit(e: React.FormEvent) {
    e.preventDefault();
    setInfoError("");
    setInfoIdentityConflict(false);

    if (!firstName.trim() || !lastName.trim() || !address.trim() || !email.trim() || !phone.trim()) {
      setInfoError("Please fill in all required fields.");
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setInfoError("Please enter a valid email address.");
      return;
    }
    if (!leaseFile) {
      setInfoError("Please attach your lease agreement before submitting.");
      return;
    }

    const validVehicles = vehicles.filter((v) => v.licensePlate.trim());

    const fd = new FormData();
    fd.append("firstName", firstName.trim());
    fd.append("lastName", lastName.trim());
    fd.append("address", address.trim());
    if (propertyAddress.trim()) fd.append("propertyAddress", propertyAddress.trim());
    fd.append("email", email.trim());
    fd.append("phone", phone.trim());

    if (secFirstName.trim() || secLastName.trim() || secEmail.trim()) {
      fd.append("secFirstName", secFirstName.trim());
      fd.append("secLastName", secLastName.trim());
      fd.append("secAddress", secSameAddress ? address.trim() : secAddress.trim());
      fd.append("secEmail", secEmail.trim());
      fd.append("secPhone", secPhone.trim());
    }

    if (validVehicles.length > 0) {
      fd.append("vehicles", JSON.stringify(validVehicles));
    }

    if (landlordName.trim()) fd.append("landlordName", landlordName.trim());
    if (landlordPhone.trim()) fd.append("landlordPhone", landlordPhone.trim());
    if (landlordEmail.trim()) fd.append("landlordEmail", landlordEmail.trim());
    if (leaseStart.trim()) fd.append("leaseStart", leaseStart.trim());
    if (leaseEnd.trim()) fd.append("leaseEnd", leaseEnd.trim());
    if (notes.trim()) fd.append("notes", notes.trim());
    fd.append("leaseDocument", leaseFile, leaseFile.name);

    setInfoSubmitting(true);
    try {
      const res = await fetch("/api/auth/tenants/register", { method: "POST", body: fd });
      if (!res.ok) {
        const data = await res.json() as { code?: string; error?: string };
        setInfoIdentityConflict(isResidentIdentityConflict(data.code));
        setInfoError(data.error ?? "Registration failed. Please try again.");
        return;
      }
      setStep("pool-rules");
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch {
      setInfoError("Registration failed. Please try again.");
    } finally {
      setInfoSubmitting(false);
    }
  }

  /* ── Step 2: Pool registration ──────────────────────────────────── */
  const [poolName, setPoolName] = useState("");
  const [cellPhone, setCellPhone] = useState("");
  const [spouseName, setSpouseName] = useState("");
  const [spouseCellPhone, setSpouseCellPhone] = useState("");
  const [streetAddress, setStreetAddress] = useState("");
  const [otherPhone, setOtherPhone] = useState("");
  const [email1, setEmail1] = useState("");
  const [email2, setEmail2] = useState("");
  const [poolPersons, setPoolPersons] = useState<PoolPerson[]>([emptyPerson()]);
  const [agreed, setAgreed] = useState(false);
  const [poolError, setPoolError] = useState("");
  const [poolSubmitting, setPoolSubmitting] = useState(false);

  const updatePerson = (i: number, field: keyof PoolPerson, val: string) => {
    setPoolPersons((prev) => prev.map((p, idx) => idx === i ? { ...p, [field]: val } : p));
  };

  useEffect(() => {
    if (step === "pool-rules") {
      if (!poolName) setPoolName(`${firstName} ${lastName}`.trim());
      if (!email1) setEmail1(email);
      if (!streetAddress) setStreetAddress(propertyAddress.trim() || address.trim());
      if (!cellPhone) setCellPhone(phone);
    }
  }, [step]);

  useEffect(() => {
    if (step === "pool-waiver" && !waiverAddress) {
      setWaiverAddress(propertyAddress.trim() || address.trim());
    }
  }, [step]);

  async function handlePoolSubmit(e: React.FormEvent) {
    e.preventDefault();
    setPoolError("");
    if (!agreed) {
      setPoolError("You must agree to the Authorization, Waiver, and Indemnification terms before submitting.");
      return;
    }
    setPoolSubmitting(true);
    try {
      const res = await fetch("/api/auth/pool-registration", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: poolName, cellPhone, spouseName, spouseCellPhone,
          streetAddress, otherPhone, email1, email2,
          applicantType: "tenant",
          poolPersons,
          waiverSignature: waiverSignatureData,
          waiverSignedName: waiverName,
          waiverSignedDate: waiverDate,
          waiverSignedAddress: waiverAddress,
          waiverMinorNames,
          waiverMinorRelationship,
          waiverInitials,
          waiverWitnessName,
          waiverWitnessTitle,
        }),
      });
      const data = await res.json() as { ok?: boolean; error?: string };
      if (!res.ok) { setPoolError(data.error ?? "Submission failed. Please try again."); return; }
      setStep("done");
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch {
      setPoolError("Network error. Please try again.");
    } finally {
      setPoolSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen flex items-start justify-center bg-muted/40 px-3 py-6 sm:p-4 sm:pt-8 overflow-x-hidden">
      <div className="w-full max-w-2xl space-y-6">

        {/* Back */}
        <div>
          <button type="button" onClick={() => navigate("/tenant-portal")}
            className="flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground transition-colors">
            <ArrowLeft className="h-4 w-4" />
            Back to Tenant Services
          </button>
        </div>

        {/* Branding */}
        <div className="text-center space-y-2">
          <Shield className="h-8 w-8 text-primary mx-auto" />
          <h1 className="text-2xl font-bold">Harpers Preserve HOA</h1>
          <p className="text-sm text-muted-foreground">Tenant Registration</p>
        </div>

        {/* Step indicator */}
        {step !== "done" && (
          <div className="flex flex-col sm:flex-row items-center justify-center gap-2">
            <div className="flex items-center gap-2">
              <div className={cn(
                "w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold border-2 transition-colors",
                step === "info"
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-green-500 bg-green-500 text-white"
              )}>
                {step === "info" ? "1" : <CheckCircle2 className="h-4 w-4" />}
              </div>
              <span className={cn(
                "text-sm font-medium",
                step === "info" ? "text-foreground" : "text-green-600"
              )}>
                Tenant Information
              </span>
            </div>

            <ChevronRight className="h-4 w-4 text-muted-foreground mx-1 rotate-90 sm:rotate-0" />

            <div className="flex items-center gap-2">
              <div className={cn(
                "w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold border-2 transition-colors",
                step === "pool-rules" || step === "pool-waiver" || step === "pool"
                  ? "border-blue-500 bg-blue-500 text-white"
                  : "border-muted-foreground/30 bg-muted text-muted-foreground"
              )}>
                2
              </div>
              <span className={cn(
                "text-sm font-medium",
                step === "pool-rules" || step === "pool-waiver" || step === "pool"
                  ? "text-foreground"
                  : "text-muted-foreground"
              )}>
                Pool Registration
              </span>
            </div>
          </div>
        )}

        {/* ── DONE ──────────────────────────────────────────────────────────── */}
        {step === "done" && (
          <div className="bg-card rounded-xl shadow-sm border p-6 sm:p-10 flex flex-col items-center gap-4 text-center">
            <CheckCircle2 className="h-16 w-16 text-green-500" />
            <div>
              <p className="font-bold text-xl">Registration Submitted!</p>
              <p className="text-muted-foreground mt-2 max-w-sm mx-auto text-sm">
                Your tenant registration and pool waiver have been received. Our staff will review your information and contact you once your access is approved.
              </p>
            </div>
            <button type="button" onClick={() => navigate("/tenant-portal")}
              className="text-sm text-muted-foreground hover:text-foreground underline underline-offset-2 mt-2">
              Return to Tenant Services
            </button>
          </div>
        )}

        {/* ── STEP 1: TENANT INFORMATION ────────────────────────────────────── */}
        {step === "info" && (
          <div className="bg-card rounded-xl shadow-sm border overflow-hidden">
            <div className="border-b px-4 py-4 sm:px-6 sm:py-5">
              <h2 className="font-semibold text-lg">Step 1 — Tenant Information</h2>
              <p className="text-sm text-muted-foreground mt-0.5">
                Submit your information and lease document to request community access as a tenant.
              </p>
            </div>

            <form onSubmit={handleInfoSubmit} className="px-4 py-5 sm:px-6 sm:py-6 space-y-6">

              {/* Primary Resident */}
              <div className="space-y-4">
                <div>
                  <h3 className="font-semibold text-sm uppercase tracking-wide text-muted-foreground">Primary Resident</h3>
                  <Separator className="mt-1.5" />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <Field id="firstName" label="First Name" required placeholder="Jane"
                    value={firstName} onChange={(v) => setFirstName(toTitleCase(v))}
                    disabled={infoSubmitting} autoFocus />
                  <Field id="lastName" label="Last Name" required placeholder="Smith"
                    value={lastName} onChange={(v) => setLastName(toTitleCase(v))}
                    disabled={infoSubmitting} />
                </div>
                <Field id="address" label="Contact / Mailing Address" required
                  placeholder="123 Harpers Preserve Blvd, Unit 4B"
                  value={address} onChange={(v) => setAddress(toTitleCase(v))}
                  disabled={infoSubmitting} />
                <Field id="propertyAddress" label="Rented Property Address (if different from above)"
                  placeholder="456 Harpers Preserve Dr, Unit 2A"
                  value={propertyAddress} onChange={(v) => setPropertyAddress(toTitleCase(v))}
                  disabled={infoSubmitting} />
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <Field id="email" label="Email" required type="email" placeholder="jane@example.com"
                    value={email} onChange={setEmail} disabled={infoSubmitting} autoComplete="email" />
                  <Field id="phone" label="Phone Number" required type="tel" placeholder="(555) 000-0000"
                    value={phone} onChange={setPhone} disabled={infoSubmitting} autoComplete="tel" />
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
                    value={secFirstName} onChange={(v) => setSecFirstName(toTitleCase(v))} disabled={infoSubmitting} />
                  <Field id="secLastName" label="Last Name" placeholder="Smith"
                    value={secLastName} onChange={(v) => setSecLastName(toTitleCase(v))} disabled={infoSubmitting} />
                </div>
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label htmlFor="secAddress" className="text-sm font-medium">Address</label>
                    <label className="flex items-center gap-1.5 cursor-pointer select-none text-sm text-muted-foreground">
                      <input type="checkbox" checked={secSameAddress}
                        onChange={(e) => {
                          setSecSameAddress(e.target.checked);
                          if (e.target.checked) setSecAddress(address);
                        }}
                        disabled={infoSubmitting} className="h-3.5 w-3.5 accent-blue-600" />
                      Same address
                    </label>
                  </div>
                  <input
                    id="secAddress"
                    className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-sm placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
                    placeholder="Same or different address"
                    value={secSameAddress ? address : secAddress}
                    onChange={(e) => { if (!secSameAddress) setSecAddress(toTitleCase(e.target.value)); }}
                    disabled={infoSubmitting || secSameAddress}
                  />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <Field id="secEmail" label="Email" type="email" placeholder="john@example.com"
                    value={secEmail} onChange={setSecEmail} disabled={infoSubmitting} />
                  <Field id="secPhone" label="Phone Number" type="tel" placeholder="(555) 000-0000"
                    value={secPhone} onChange={setSecPhone} disabled={infoSubmitting} />
                </div>
              </div>

              {/* Vehicle Information */}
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
                          onChange={(e) => updateVehicle(i, "year", e.target.value)}
                          disabled={infoSubmitting} className="h-9" />
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor={`vMake${i}`}>Make</Label>
                        <Input id={`vMake${i}`} placeholder="Toyota" value={v.make}
                          onChange={(e) => updateVehicle(i, "make", toTitleCase(e.target.value))}
                          disabled={infoSubmitting} className="h-9" />
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor={`vModel${i}`}>Model</Label>
                        <Input id={`vModel${i}`} placeholder="Camry" value={v.model}
                          onChange={(e) => updateVehicle(i, "model", toTitleCase(e.target.value))}
                          disabled={infoSubmitting} className="h-9" />
                      </div>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div className="space-y-1.5">
                        <Label htmlFor={`vColor${i}`}>Color</Label>
                        <Input id={`vColor${i}`} placeholder="Silver" value={v.color}
                          onChange={(e) => updateVehicle(i, "color", toTitleCase(e.target.value))}
                          disabled={infoSubmitting} className="h-9" />
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor={`vPlate${i}`}>License Plate</Label>
                        <Input id={`vPlate${i}`} placeholder="ABC1234" value={v.licensePlate}
                          className="uppercase h-9"
                          onChange={(e) => updateVehicle(i, "licensePlate", e.target.value.replace(/[\s-]+/g, "").toUpperCase())}
                          disabled={infoSubmitting} />
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor={`vRfid${i}`}>Toll Tag / EZ-Tag #</Label>
                        <Input id={`vRfid${i}`} placeholder="e.g. HCTR11342201" value={v.rfidTag}
                          onChange={(e) => updateVehicle(i, "rfidTag", e.target.value)}
                          disabled={infoSubmitting} className="h-9" />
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
                  disabled={infoSubmitting} className="gap-2">
                  <Plus className="w-4 h-4" /> Add Another Vehicle
                </Button>
              </div>

              {/* Landlord / Lease Information */}
              <div className="space-y-4">
                <div>
                  <h3 className="font-semibold text-sm uppercase tracking-wide text-muted-foreground">
                    Landlord / Lease Information <span className="normal-case font-normal text-xs">(optional)</span>
                  </h3>
                  <Separator className="mt-1.5" />
                </div>
                <Field id="landlordName" label="Landlord Name" placeholder="John Doe"
                  value={landlordName} onChange={(v) => setLandlordName(toTitleCase(v))} disabled={infoSubmitting} />
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <Field id="landlordPhone" label="Landlord Phone" type="tel" placeholder="(555) 000-0000"
                    value={landlordPhone} onChange={setLandlordPhone} disabled={infoSubmitting} />
                  <Field id="landlordEmail" label="Landlord Email" type="email" placeholder="landlord@example.com"
                    value={landlordEmail} onChange={setLandlordEmail} disabled={infoSubmitting} />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <Field id="leaseStart" label="Lease Start Date" type="date"
                    value={leaseStart} onChange={setLeaseStart} disabled={infoSubmitting} />
                  <Field id="leaseEnd" label="Lease End Date" type="date"
                    value={leaseEnd} onChange={setLeaseEnd} disabled={infoSubmitting} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="notes">Additional Notes</Label>
                  <textarea
                    id="notes" placeholder="Any additional information..."
                    value={notes} onChange={(e) => setNotes(e.target.value)}
                    disabled={infoSubmitting} rows={3}
                    className="flex w-full rounded-md border border-input bg-background px-3 py-2 text-sm shadow-sm placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 resize-none"
                  />
                </div>
              </div>

              {/* Lease Document */}
              <div className="space-y-4">
                <div>
                  <h3 className="font-semibold text-sm uppercase tracking-wide text-muted-foreground">Lease Document</h3>
                  <Separator className="mt-1.5" />
                </div>
                <div className="space-y-2">
                  <Label>
                    Upload Lease Agreement <span className="text-destructive">*</span>{" "}
                    <span className="normal-case font-normal text-xs text-muted-foreground">(PDF or image, max 10 MB)</span>
                  </Label>
                  {leaseFile ? (
                    <div className="flex items-center gap-2 rounded-md border border-input bg-muted/40 px-3 py-2 text-sm">
                      <Paperclip className="h-4 w-4 text-muted-foreground shrink-0" />
                      <span className="flex-1 truncate text-foreground">{leaseFile.name}</span>
                      <span className="text-xs text-muted-foreground whitespace-nowrap">
                        {(leaseFile.size / 1024).toFixed(0)} KB
                      </span>
                      <button type="button" onClick={removeFile} disabled={infoSubmitting}
                        className="ml-1 text-muted-foreground hover:text-foreground" aria-label="Remove file">
                        <X className="h-4 w-4" />
                      </button>
                    </div>
                  ) : (
                    <label htmlFor="leaseDocument"
                      className="flex cursor-pointer items-center gap-2 rounded-md border border-dashed border-input bg-muted/20 px-4 py-4 text-sm text-muted-foreground hover:bg-muted/40 transition-colors">
                      <Paperclip className="h-4 w-4 shrink-0" />
                      <span>Click to attach your lease agreement</span>
                      <input ref={fileInputRef} id="leaseDocument" type="file"
                        accept=".pdf,.jpg,.jpeg,.png,.webp,.gif"
                        onChange={handleFileChange} disabled={infoSubmitting} className="sr-only" />
                    </label>
                  )}
                  <p className="text-xs text-muted-foreground">
                    Uploading your lease helps staff verify your tenancy and approve your access request faster.
                  </p>
                </div>
              </div>

              {infoError && (
                <RegistrationError message={infoError} identityConflict={infoIdentityConflict} />
              )}

              <Button type="submit" className="w-full gap-2" disabled={infoSubmitting}>
                {infoSubmitting ? "Submitting…" : (<>Continue <ChevronRight className="h-4 w-4" /></>)}
              </Button>
            </form>
          </div>
        )}

        {/* ── POOL RULES ────────────────────────────────────────────────────── */}
        {step === "pool-rules" && (
          <div className="bg-card rounded-xl shadow-sm border overflow-hidden">
            <div className="px-6 py-5 bg-green-800">
              <h2 className="font-bold text-xl text-white text-center tracking-wide">Pool Rules</h2>
              <p className="text-green-200 text-sm text-center mt-1">Harper's Preserve Community Association</p>
            </div>
            <div className="px-4 py-5 sm:px-6 sm:py-6 space-y-4">
              <p className="font-bold text-base text-center text-destructive">NO LIFEGUARD ON DUTY — SWIM AT YOUR OWN RISK</p>
              <ol className="list-decimal list-outside ml-5 space-y-3 text-sm leading-relaxed">
                <li>Proper identification required. Residents must accompany guests.</li>
                <li>Children under 14 must be accompanied by guardian 18 years or older.</li>
                <li>Non-swimming children should not be near pool without a guardian at any time. Parents or guardians are responsible for supervision of children at all times.</li>
                <li>Board, Pool Committee, Management and Pool Company are the only authorized personnel to enter pump room and storage areas.</li>
                <li>No running or excessive horseplay.</li>
                <li>No loud, abusive or vulgar language or music.</li>
                <li>Absolutely no pets except seeing-eye dogs in pool area.</li>
                <li>Only regulation pool toys allowed: Beach balls, diving rings, goggles, snorkels or fins.</li>
                <li>No electrical appliances.</li>
                <li>No glass items in pool or pool area.</li>
                <li>No food, drinks, gum, balloons, or cigarettes in or around the pool.</li>
                <li>No alcoholic beverages.</li>
                <li>Swimsuits only — No skinny dipping.</li>
                <li>All persons with open cuts and sores are not allowed in the pool.</li>
                <li>No diving.</li>
                <li>Persons leaving the fenced area shall shower before re-entering the pool.</li>
                <li>No misuse of pool furniture.</li>
                <li>All residents must use the gate access system to enter the pool area. Do not follow behind anyone and do not allow anyone to follow you in on your "swipe" in.</li>
                <li>Parents/guardians/caretakers MUST monitor THEIR children at ALL times!</li>
              </ol>
              <p className="font-bold text-sm text-center border-t pt-4">
                Harper's Preserve CAI Board Members will have full &amp; final authority on all pool matters.
              </p>
            </div>
            <div className="border-t px-6 py-5 bg-muted/30 space-y-4">
              <div className="flex flex-col sm:flex-row items-start sm:items-center gap-3">
                <label htmlFor="rulesInitials" className="text-sm font-semibold whitespace-nowrap shrink-0">
                  Initials <span className="text-destructive">*</span>
                </label>
                <Input
                  id="rulesInitials" value={rulesInitials}
                  onChange={(e) => setRulesInitials(e.target.value.toUpperCase())}
                  placeholder="e.g. J.S."
                  className="w-32 h-9 font-semibold tracking-widest text-center uppercase"
                  maxLength={6} autoComplete="off"
                />
                <p className="text-xs text-muted-foreground">
                  By initialing, you confirm you have read and agree to the pool rules above.
                </p>
              </div>
              <Button className="w-full gap-2" disabled={!rulesInitials.trim()}
                onClick={() => { setStep("pool-waiver"); window.scrollTo({ top: 0, behavior: "smooth" }); }}>
                Continue <ChevronRight className="h-4 w-4" />
              </Button>
            </div>
          </div>
        )}

        {/* ── POOL WAIVER ───────────────────────────────────────────────────── */}
        {step === "pool-waiver" && (
          <div className="bg-card rounded-xl shadow-sm border overflow-hidden">
            <div className="bg-green-900 px-3 py-5 sm:px-6 flex items-center justify-center gap-4">
              <div className="flex flex-wrap items-center justify-center gap-2 sm:gap-3">
                <div className="border-2 border-green-300 px-3 py-1">
                  <span className="text-white font-serif font-bold tracking-[0.3em] text-lg uppercase">Harper's</span>
                </div>
                <Waves className="h-8 w-8 text-green-300" />
                <div className="border-2 border-green-300 px-3 py-1">
                  <span className="text-white font-serif font-bold tracking-[0.3em] text-lg uppercase">Preserve</span>
                </div>
              </div>
            </div>

            <div className="px-4 py-5 sm:px-8 sm:py-6 space-y-5 text-sm leading-relaxed">
              <p className="font-bold text-center text-base">Harpers Preserve CAI</p>

              <p>
                Any individual(s) who are reported to be/or found to be in violation of any of the pool rules will be reported to the
                Association Board and/or the Police Department (as applicable). Infractions or repeat offenses may result in disciplinary
                action up to and including immediate loss of pool privileges at the discretion of the Board. The nature of the situation
                will be considered and action(s) toward resolution will be at the Board's discretion.
              </p>

              <p className="font-bold text-center">Please read below very carefully:</p>

              <p>
                By signing this document, you acknowledge that you are signing on behalf of all family members and guests. You agree to
                make them aware of all pool rules and will help your community by making sure these rules are followed by your family and
                friends. You are also acknowledging that you, your family and friends using this pool do so at their own risk. There is a
                real possibility that you, your family and friends could be exposed, become sick and possibly die. You agree that the
                Association, the Board, the Management Company and Pool Company are not responsible for your safety and wellbeing.
                Entering and using these facilities is at your own risk and you do so voluntarily. The Association, the Board, the
                Management Company and Pool Company strongly urge you to weigh the risk to yourself, your family and friends.
              </p>

              <p>
                In consideration of my participation in this activity, I agree (on behalf of myself, my heirs, executors, administrators,
                and assigns) to release, discharge, waive and relinquish Harpers Preserve Community Association Inc. (or its officers,
                agents, and employees) from any and all liabilities, claims, or actions for personal injury, property damage, or wrongful
                death which may arise out of my participation.
              </p>

              <div className="space-y-1">
                <p className="font-bold">NOTICE:</p>
                <p className="font-bold">
                  There is no lifeguard on duty at the pool. All persons using the pool do so at their own risk. The Harper's Preserve
                  Community Association Inc., its Board of Directors, management company, and staff are not responsible for accidents,
                  injuries, or loss of personal property.
                </p>
              </div>

              <div className="space-y-2">
                <p className="font-bold">WAIVER AND RELEASE OF LIABILITY:</p>
                <p>By signing below, I acknowledge and agree to the following:</p>
                <ol className="list-decimal list-outside ml-5 space-y-2">
                  <li>I understand that swimming and pool activities involve inherent risks, including but not limited to the risk of drowning, injury, or death.</li>
                  <li>I agree to abide by all posted pool rules and regulations.</li>
                  <li>I certify that I am physically able to participate in swimming activities and that I am responsible for my own safety and the safety of any minors or guests in my care.</li>
                  <li>I, for myself and on behalf of my heirs, assigns, personal representatives, and next of kin, hereby release, indemnify, and hold harmless Harper's Preserve Community Association Inc., its Board of Directors, management company, and staff from any and all liability, claims, demands, losses, or damages arising out of or related to my use of the pool facilities.</li>
                  <li>I understand that failure to comply with pool rules may result in loss of pool privileges.</li>
                </ol>
              </div>

              {/* Minor section */}
              <div className="space-y-3 pt-1">
                <p className="italic">If you are signing for a minor(s):</p>
                <div className="space-y-3">
                  <div className="space-y-1">
                    <Label htmlFor="waiverMinorNames">Minor's Name(s)</Label>
                    <Input id="waiverMinorNames" value={waiverMinorNames}
                      onChange={(e) => setWaiverMinorNames(toTitleCase(e.target.value))}
                      placeholder="Full name(s) of minors" className="h-9" />
                    <p className="text-xs text-muted-foreground">If more space is needed, please write names on back of this form. All minors must be listed on this page.</p>
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="waiverMinorRelationship">Relationship to Minor</Label>
                    <Input id="waiverMinorRelationship" value={waiverMinorRelationship}
                      onChange={(e) => setWaiverMinorRelationship(toTitleCase(e.target.value))}
                      placeholder="e.g. Parent, Guardian" className="h-9 w-full sm:w-48" />
                  </div>
                </div>
              </div>

              {/* Signature fields */}
              <div className="space-y-4 border-t pt-5">
                <SignaturePad
                  onSigned={() => setWaiverSigned(true)}
                  onCleared={() => { setWaiverSigned(false); setWaiverSignatureData(""); }}
                  onDataURL={(url) => setWaiverSignatureData(url)}
                />
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1">
                    <Label htmlFor="waiverName">Name (printed) <span className="text-destructive">*</span></Label>
                    <Input id="waiverName" value={waiverName}
                      onChange={(e) => setWaiverName(toTitleCase(e.target.value))}
                      placeholder="Full legal name" className="h-9" />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="waiverDate">Date <span className="text-destructive">*</span></Label>
                    <Input id="waiverDate" type="date" value={waiverDate}
                      onChange={(e) => setWaiverDate(e.target.value)} className="h-9" />
                  </div>
                </div>
                <div className="space-y-1">
                  <Label htmlFor="waiverAddress">Address</Label>
                  <Input id="waiverAddress" value={waiverAddress}
                    onChange={(e) => setWaiverAddress(toTitleCase(e.target.value))}
                    placeholder="Street address" className="h-9" />
                </div>
              </div>

              {/* Witness */}
              <div className="space-y-3 border-t pt-4">
                <p className="text-sm font-semibold">Witnessed by:</p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1">
                    <Label htmlFor="waiverWitnessName">Name (printed)</Label>
                    <Input id="waiverWitnessName" value={waiverWitnessName}
                      onChange={(e) => setWaiverWitnessName(toTitleCase(e.target.value))}
                      placeholder="Witness name" className="h-9" />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="waiverWitnessTitle">Title</Label>
                    <Input id="waiverWitnessTitle" value={waiverWitnessTitle}
                      onChange={(e) => setWaiverWitnessTitle(toTitleCase(e.target.value))}
                      placeholder="Title" className="h-9" />
                  </div>
                </div>
              </div>

              {/* Initials + continue */}
              <div className="border-t pt-5 space-y-4">
                <div className="flex flex-col sm:flex-row items-start sm:items-center gap-3">
                  <label htmlFor="waiverInitials" className="text-sm font-semibold whitespace-nowrap shrink-0">
                    Initials <span className="text-destructive">*</span>
                  </label>
                  <Input id="waiverInitials" value={waiverInitials}
                    onChange={(e) => setWaiverInitials(e.target.value.toUpperCase())}
                    placeholder="e.g. J.S."
                    className="w-32 h-9 font-semibold tracking-widest text-center uppercase"
                    maxLength={6} autoComplete="off"
                  />
                  <p className="text-xs text-muted-foreground">By initialing, you confirm you have read and agree to the waiver above.</p>
                </div>
                <Button className="w-full gap-2"
                  disabled={!waiverSigned || !waiverName.trim() || !waiverDate.trim() || !waiverInitials.trim()}
                  onClick={() => { setStep("pool"); window.scrollTo({ top: 0, behavior: "smooth" }); }}>
                  Continue <ChevronRight className="h-4 w-4" />
                </Button>
              </div>
            </div>
          </div>
        )}

        {/* ── POOL REGISTRATION ─────────────────────────────────────────────── */}
        {step === "pool" && (
          <form onSubmit={handlePoolSubmit}>
            <div className="bg-card rounded-xl shadow-sm border overflow-hidden">
              <div className="border-b px-4 py-4 sm:px-6 sm:py-5 flex items-start sm:items-center gap-3">
                <Waves className="h-5 w-5 text-blue-600 shrink-0" />
                <div>
                  <h2 className="font-semibold text-lg">Step 2 — Pool Registration</h2>
                  <p className="text-sm text-muted-foreground mt-0.5">
                    Harper's Preserve Community Association — Registration Form and Usage Release Agreement
                  </p>
                </div>
              </div>

              <div className="px-4 py-5 sm:px-6 sm:py-6 space-y-6">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-4">
                  <Field id="poolName" label="Name" required value={poolName} onChange={setPoolName}
                    disabled={poolSubmitting} placeholder="Full name" />
                  <Field id="cellPhone" label="Cell Phone" value={cellPhone} onChange={setCellPhone}
                    disabled={poolSubmitting} placeholder="(555) 000-0000" type="tel" />
                  <Field id="spouseName" label="Spouse's Name" value={spouseName} onChange={setSpouseName}
                    disabled={poolSubmitting} placeholder="Full name" />
                  <Field id="spouseCellPhone" label="Spouse's Cell Phone" value={spouseCellPhone}
                    onChange={setSpouseCellPhone} disabled={poolSubmitting} placeholder="(555) 000-0000" type="tel" />
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="streetAddress">
                    Street Address<span className="text-destructive ml-0.5">*</span>
                  </Label>
                  <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto] gap-3 items-end">
                    <Input id="streetAddress" value={streetAddress}
                      onChange={(e) => setStreetAddress(toTitleCase(e.target.value))}
                      placeholder="123 Harpers Preserve Blvd" disabled={poolSubmitting} className="h-9" />
                    <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                      <Label htmlFor="otherPhone" className="text-sm whitespace-nowrap">Other Phone</Label>
                      <Input id="otherPhone" value={otherPhone} onChange={(e) => setOtherPhone(e.target.value)}
                        placeholder="(555) 000-0000" disabled={poolSubmitting} className="h-9 w-full sm:w-40" type="tel" />
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-4">
                  <Field id="email1" label="Email 1" required type="email" value={email1} onChange={setEmail1}
                    disabled={poolSubmitting} placeholder="name@example.com" />
                  <Field id="email2" label="Email 2" type="email" value={email2} onChange={setEmail2}
                    disabled={poolSubmitting} placeholder="spouse@example.com" />
                </div>

                <Separator />

                {/* Pool Access Persons */}
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
                    <p className="font-semibold text-sm">Registered Persons for Pool Access</p>
                    <Button type="button" variant="outline" size="sm"
                      onClick={() => setPoolPersons((prev) => [...prev, emptyPerson()])}
                      disabled={poolSubmitting} className="gap-1.5">
                      <Plus className="h-3.5 w-3.5" /> Add Person
                    </Button>
                  </div>
                  <div className="space-y-3">
                    <div className="hidden sm:grid grid-cols-[1fr_1fr_6rem_2rem] gap-3 px-1">
                      <span className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Name</span>
                      <span className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Relationship</span>
                      <span className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Age</span>
                      <span />
                    </div>
                    {poolPersons.map((person, i) => (
                      <div key={i} className="grid grid-cols-1 sm:grid-cols-[1fr_1fr_6rem_2rem] gap-3 items-center border rounded-md p-3 sm:border-0 sm:p-0">
                        <Input value={person.name}
                          onChange={(e) => updatePerson(i, "name", toTitleCase(e.target.value))}
                          placeholder="Full name" disabled={poolSubmitting} className="h-9" />
                        <Input value={person.relationship}
                          onChange={(e) => updatePerson(i, "relationship", toTitleCase(e.target.value))}
                          placeholder="e.g. Child, Spouse" disabled={poolSubmitting} className="h-9" />
                        <Input value={person.age}
                          onChange={(e) => updatePerson(i, "age", e.target.value)}
                          placeholder="Age" disabled={poolSubmitting} className="h-9" />
                        <Button type="button" variant="ghost" size="icon"
                          onClick={() => { if (poolPersons.length > 1) setPoolPersons((prev) => prev.filter((_, idx) => idx !== i)); }}
                          disabled={poolSubmitting || poolPersons.length <= 1}
                          className="h-8 w-8 text-muted-foreground hover:text-destructive">
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    ))}
                  </div>
                </div>

                <Separator />

                {/* Waiver / Indemnification */}
                <div className="space-y-4 text-sm">
                  <div>
                    <p className="font-bold mb-2">
                      I. Authorization, Waiver, and Indemnification by Parent(s) or Legal Guardian(s) (Minor Child(ren) Under 18 years old)
                    </p>
                    <p className="text-justify leading-relaxed text-muted-foreground">
                      I, for myself, my heirs, and for any minor children listed above (each, a "User"), HOLD HARMLESS AND RELEASE{" "}
                      <span className="underline font-medium text-foreground">HARPER'S PRESERVE COMMUNITY ASSOCIATION, INC.</span> (the "Association"),
                      and the Association's managers, agents, employees, affiliates, officers, and directors (the "Released Parties"),
                      from any and all claims, causes of action, demands, losses, damages, expenses, and costs, including, but not limited to,
                      any claim for personal injury or property damage, including death, arising out of or relating in any way to use of the
                      Association's facilities or property (the "Property"), including any such claims arising out of or caused by any act or
                      omission by the Released Parties, INCLUDING ANY NEGLIGENT ACTS BY THE RELEASED PARTIES, and{" "}
                      <strong>AGREE TO INDEMNIFY AND HOLD HARMLESS THE RELEASED PARTIES FROM AND AGAINST ANY AND ALL LOSSES, DAMAGES, COSTS,
                      AND LIABILITIES ARISING OUT OF OR CONNECTED WITH SUCH USER'S USE OF THE PROPERTY,{" "}
                      <span className="underline italic">INCLUDING ANY NEGLIGENT ACT OR ACTS BY THE RELEASED PARTIES.</span></strong>
                    </p>
                  </div>
                  <div className="border rounded-md p-4 bg-muted/30">
                    <p className="italic text-justify leading-relaxed">
                      I have read and understand the terms of these Authorization and Waivers and have willingly signed below as my own free act,
                      being both of lawful age and legally competent and authorized to do so.
                    </p>
                  </div>
                  <label className="flex items-start gap-3 cursor-pointer select-none group">
                    <input type="checkbox" checked={agreed}
                      onChange={(e) => setAgreed(e.target.checked)}
                      disabled={poolSubmitting} className="mt-0.5 h-4 w-4 accent-blue-600 flex-shrink-0" />
                    <span className="text-sm group-hover:text-foreground transition-colors">
                      I have read and agree to the Authorization, Waiver, and Indemnification terms above.
                    </span>
                  </label>
                </div>

                {poolError && (
                  <p className="text-sm text-destructive bg-destructive/10 border border-destructive/20 rounded-md px-3 py-2">
                    {poolError}
                  </p>
                )}

                <Button type="submit" disabled={poolSubmitting} className="w-full bg-blue-600 hover:bg-blue-700 text-white">
                  {poolSubmitting ? "Submitting…" : "Submit Tenant Registration"}
                </Button>
              </div>
            </div>
          </form>
        )}

        <p className="text-center text-xs text-muted-foreground pb-8">
          Harpers Preserve HOA — secure community access portal
        </p>
      </div>
    </div>
  );
}
