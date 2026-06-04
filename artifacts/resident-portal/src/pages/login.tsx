import { useState, useEffect } from "react";
import { useLocation, useSearch } from "wouter";
import { Shield, Eye, EyeOff, CheckCircle2, Plus, Trash2, Car, Waves } from "lucide-react";
import { useAuth } from "@/contexts/auth-context";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { ezTagToWiegand26Hex } from "@/lib/wiegand";

function useSetupNeeded(): boolean | null {
  const [setupNeeded, setSetupNeeded] = useState<boolean | null>(null);
  useEffect(() => {
    fetch("/api/auth/setup-needed", { credentials: "include" })
      .then((r) => r.json())
      .then((d: { setupNeeded: boolean }) => setSetupNeeded(d.setupNeeded))
      .catch(() => setSetupNeeded(false));
  }, []);
  return setupNeeded;
}

type Mode = "login" | "register";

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

export default function Login() {
  const { user, isLoading, login, refetch } = useAuth();
  const [, navigate] = useLocation();
  const search = useSearch();
  const setupNeeded = useSetupNeeded();
  const [mode, setMode] = useState<Mode>("login");

  // Login / setup
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  // Primary resident
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [address, setAddress] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");

  // Secondary contact
  const [secFirstName, setSecFirstName] = useState("");
  const [secLastName, setSecLastName] = useState("");
  const [secAddress, setSecAddress] = useState("");
  const [secEmail, setSecEmail] = useState("");
  const [secPhone, setSecPhone] = useState("");

  // Vehicles
  const [vehicles, setVehicles] = useState<VehicleEntry[]>([emptyVehicle()]);

  const [regError, setRegError] = useState("");
  const [regSubmitting, setRegSubmitting] = useState(false);
  const [regDone, setRegDone] = useState(false);

  useEffect(() => {
    if (!isLoading && user) {
      navigate(user.role === "board" ? "/board" : "/");
    }
  }, [user, isLoading, navigate]);

  useEffect(() => {
    const params = new URLSearchParams(search);
    if (params.get("tab") === "gate") setMode("register");
  }, [search]);

  function switchMode(next: Mode) {
    setMode(next);
    setError("");
    setRegError("");
  }

  function updateVehicle(index: number, field: keyof VehicleEntry, value: string) {
    setVehicles((prev) => prev.map((v, i) => i === index ? { ...v, [field]: value } : v));
  }

  function addVehicle() {
    setVehicles((prev) => [...prev, emptyVehicle()]);
  }

  function removeVehicle(index: number) {
    setVehicles((prev) => prev.filter((_, i) => i !== index));
  }

  async function handleSetup(e: React.FormEvent) {
    e.preventDefault();
    if (!username.trim() || !password.trim() || !displayName.trim()) { setError("All fields are required"); return; }
    if (username.length < 3) { setError("Username must be at least 3 characters"); return; }
    if (password.length < 8) { setError("Password must be at least 8 characters"); return; }
    setSubmitting(true); setError("");
    try {
      const res = await fetch("/api/auth/setup", {
        method: "POST", credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password, displayName }),
      });
      if (!res.ok) { setError(((await res.json()) as { error?: string }).error ?? "Setup failed"); return; }
      await refetch(); navigate("/");
    } catch { setError("Setup failed. Please try again."); }
    finally { setSubmitting(false); }
  }

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    if (!username.trim() || !password.trim()) { setError("Username and password are required"); return; }
    setSubmitting(true); setError("");
    try { await login(username, password); }
    catch (err) { setError(err instanceof Error ? err.message : "Login failed"); }
    finally { setSubmitting(false); }
  }

  async function handleRegister(e: React.FormEvent) {
    e.preventDefault();
    if (!firstName.trim() || !lastName.trim() || !address.trim() || !email.trim() || !phone.trim()) {
      setRegError("Please fill in all required primary resident fields.");
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setRegError("Please enter a valid email address.");
      return;
    }
    setRegSubmitting(true); setRegError("");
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
        setRegError(((await res.json()) as { error?: string }).error ?? "Registration failed. Please try again.");
        return;
      }
      setRegDone(true);
    } catch { setRegError("Registration failed. Please try again."); }
    finally { setRegSubmitting(false); }
  }

  function resetAndGoBack() {
    setRegDone(false);
    setFirstName(""); setLastName(""); setAddress(""); setEmail(""); setPhone("");
    setSecFirstName(""); setSecLastName(""); setSecAddress(""); setSecEmail(""); setSecPhone("");
    setVehicles([emptyVehicle()]);
    switchMode("login");
  }

  if (isLoading || setupNeeded === null) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-muted/40">
        <div className="text-muted-foreground text-sm">Loading…</div>
      </div>
    );
  }

  const isSetup = setupNeeded;

  return (
    <div className="min-h-screen flex items-start justify-center bg-muted/40 p-4 pt-8">
      <div className={`w-full space-y-6 ${mode === "register" ? "max-w-2xl" : "max-w-sm"}`}>
        {/* Branding */}
        <div className="text-center space-y-2">
          <Shield className="h-8 w-8 text-primary mx-auto" />
          <h1 className="text-2xl font-bold">Harpers Preserve HOA</h1>
          <p className="text-sm text-muted-foreground">Access Management Portal</p>
        </div>

        {/* Tab switcher */}
        {!isSetup && (
          <div className="flex rounded-lg border bg-muted/50 p-1 gap-1">
            <button type="button" onClick={() => switchMode("login")}
              className={`flex-1 rounded-md py-1.5 text-sm font-medium transition-colors ${mode === "login" ? "bg-background shadow-sm text-foreground" : "text-muted-foreground hover:text-foreground"}`}>
              Staff Sign In
            </button>
            <button type="button" onClick={() => switchMode("register")}
              className={`flex-1 rounded-md py-1.5 text-sm font-medium transition-colors ${mode === "register" ? "bg-background shadow-sm text-foreground" : "text-muted-foreground hover:text-foreground"}`}>
              Access Registration
            </button>
            <button type="button" onClick={() => navigate("/amenities-registration")}
              className="flex-1 rounded-md py-1.5 text-sm font-medium transition-colors text-muted-foreground hover:text-foreground flex items-center justify-center gap-1.5">
              <Waves className="h-3.5 w-3.5" />
              Amenities Registration
            </button>
          </div>
        )}

        {/* ── Staff sign-in / first-run setup ── */}
        {(isSetup || mode === "login") && (
          <Card>
            <CardHeader className="pb-4">
              <CardTitle className="text-lg">{isSetup ? "Create Admin Account" : "Sign In"}</CardTitle>
              <CardDescription>
                {isSetup ? "Welcome! Set up your initial staff account to get started." : "Enter your credentials to access the portal."}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <form onSubmit={isSetup ? handleSetup : handleLogin} className="space-y-4">
                {isSetup && (
                  <Field id="displayName" label="Your Name" placeholder="e.g. Jane Smith"
                    value={displayName} onChange={setDisplayName} disabled={submitting} autoComplete="name" />
                )}
                <Field id="username" label="Username" placeholder="username"
                  value={username} onChange={setUsername} disabled={submitting} autoFocus autoComplete="username" />
                <div className="space-y-1.5">
                  <Label htmlFor="password">Password</Label>
                  <div className="relative">
                    <Input id="password" type={showPassword ? "text" : "password"}
                      placeholder={isSetup ? "min. 8 characters" : "password"}
                      value={password} onChange={(e) => setPassword(e.target.value)}
                      autoComplete={isSetup ? "new-password" : "current-password"}
                      disabled={submitting} className="pr-10" />
                    <button type="button" tabIndex={-1}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                      onClick={() => setShowPassword((v) => !v)}>
                      {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>
                {error && <p className="text-sm text-destructive">{error}</p>}
                <Button type="submit" className="w-full" disabled={submitting}>
                  {submitting ? (isSetup ? "Creating account…" : "Signing in…") : (isSetup ? "Create Account & Sign In" : "Sign In")}
                </Button>
              </form>
            </CardContent>
          </Card>
        )}

        {/* ── Resident self-registration ── */}
        {!isSetup && mode === "register" && (
          <Card>
            <CardHeader className="pb-4">
              <CardTitle className="text-lg">Access Registration</CardTitle>
              <CardDescription>
                Submit your information to request community access. Our staff will review and contact you.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {regDone ? (
                <div className="flex flex-col items-center gap-4 py-6 text-center">
                  <CheckCircle2 className="h-12 w-12 text-green-500" />
                  <div>
                    <p className="font-semibold text-lg">Registration Submitted!</p>
                    <p className="text-sm text-muted-foreground mt-1 max-w-sm">
                      Our staff will review your information and contact you to complete your community access setup.
                    </p>
                  </div>
                  <div className="w-full max-w-sm space-y-3 mt-1">
                    <Button
                      className="w-full gap-2 bg-blue-600 hover:bg-blue-700 text-white"
                      onClick={() => navigate("/amenities-registration")}
                    >
                      <Waves className="h-4 w-4" />
                      Register for Pool Access
                    </Button>
                    <Button variant="outline" className="w-full" onClick={resetAndGoBack}>
                      Back to Sign In
                    </Button>
                  </div>
                </div>
              ) : (
                <form onSubmit={handleRegister} className="space-y-6">

                  {/* ── Section 1: Primary Resident ── */}
                  <div className="space-y-4">
                    <div>
                      <h3 className="font-semibold text-sm uppercase tracking-wide text-muted-foreground">Primary Resident</h3>
                      <Separator className="mt-1.5" />
                    </div>
                    <div className="grid grid-cols-2 gap-4">
                      <Field id="firstName" label="First Name" required placeholder="Jane"
                        value={firstName} onChange={setFirstName} disabled={regSubmitting} autoFocus />
                      <Field id="lastName" label="Last Name" required placeholder="Smith"
                        value={lastName} onChange={setLastName} disabled={regSubmitting} />
                    </div>
                    <Field id="address" label="Address" required placeholder="123 Harpers Preserve Blvd"
                      value={address} onChange={setAddress} disabled={regSubmitting} />
                    <div className="grid grid-cols-2 gap-4">
                      <Field id="email" label="Email" required type="email" placeholder="jane@example.com"
                        value={email} onChange={setEmail} disabled={regSubmitting} autoComplete="email" />
                      <Field id="phone" label="Phone Number" required type="tel" placeholder="(555) 000-0000"
                        value={phone} onChange={setPhone} disabled={regSubmitting} autoComplete="tel" />
                    </div>
                  </div>

                  {/* ── Section 2: Secondary Contact ── */}
                  <div className="space-y-4">
                    <div>
                      <h3 className="font-semibold text-sm uppercase tracking-wide text-muted-foreground">
                        Secondary Contact <span className="normal-case font-normal text-xs">(optional)</span>
                      </h3>
                      <Separator className="mt-1.5" />
                    </div>
                    <div className="grid grid-cols-2 gap-4">
                      <Field id="secFirstName" label="First Name" placeholder="John"
                        value={secFirstName} onChange={setSecFirstName} disabled={regSubmitting} />
                      <Field id="secLastName" label="Last Name" placeholder="Smith"
                        value={secLastName} onChange={setSecLastName} disabled={regSubmitting} />
                    </div>
                    <Field id="secAddress" label="Address" placeholder="Same or different address"
                      value={secAddress} onChange={setSecAddress} disabled={regSubmitting} />
                    <div className="grid grid-cols-2 gap-4">
                      <Field id="secEmail" label="Email" type="email" placeholder="john@example.com"
                        value={secEmail} onChange={setSecEmail} disabled={regSubmitting} />
                      <Field id="secPhone" label="Phone Number" type="tel" placeholder="(555) 000-0000"
                        value={secPhone} onChange={setSecPhone} disabled={regSubmitting} />
                    </div>
                  </div>

                  {/* ── Section 3: Vehicles ── */}
                  <div className="space-y-4">
                    <div>
                      <h3 className="font-semibold text-sm uppercase tracking-wide text-muted-foreground">
                        Vehicle Information <span className="normal-case font-normal text-xs">(optional)</span>
                      </h3>
                      <Separator className="mt-1.5" />
                    </div>

                    {vehicles.map((v, i) => (
                      <div key={i} className="border rounded-lg p-4 space-y-3 bg-muted/20">
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-2 text-sm font-medium text-muted-foreground">
                            <Car className="w-4 h-4" />
                            Vehicle {i + 1}
                          </div>
                          {vehicles.length > 1 && (
                            <button type="button" onClick={() => removeVehicle(i)}
                              className="text-muted-foreground hover:text-destructive transition-colors">
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )}
                        </div>
                        <div className="grid grid-cols-3 gap-3">
                          <div className="space-y-1.5">
                            <Label htmlFor={`vYear${i}`}>Year</Label>
                            <Input id={`vYear${i}`} placeholder="2022" value={v.year}
                              onChange={(e) => updateVehicle(i, "year", e.target.value)} disabled={regSubmitting} />
                          </div>
                          <div className="space-y-1.5">
                            <Label htmlFor={`vMake${i}`}>Make</Label>
                            <Input id={`vMake${i}`} placeholder="Toyota" value={v.make}
                              onChange={(e) => updateVehicle(i, "make", e.target.value)} disabled={regSubmitting} />
                          </div>
                          <div className="space-y-1.5">
                            <Label htmlFor={`vModel${i}`}>Model</Label>
                            <Input id={`vModel${i}`} placeholder="Camry" value={v.model}
                              onChange={(e) => updateVehicle(i, "model", e.target.value)} disabled={regSubmitting} />
                          </div>
                        </div>
                        <div className="grid grid-cols-3 gap-3">
                          <div className="space-y-1.5">
                            <Label htmlFor={`vColor${i}`}>Color</Label>
                            <Input id={`vColor${i}`} placeholder="Silver" value={v.color}
                              onChange={(e) => updateVehicle(i, "color", e.target.value)} disabled={regSubmitting} />
                          </div>
                          <div className="space-y-1.5">
                            <Label htmlFor={`vPlate${i}`}>License Plate</Label>
                            <Input id={`vPlate${i}`} placeholder="ABC-1234" value={v.licensePlate}
                              className="uppercase"
                              onChange={(e) => updateVehicle(i, "licensePlate", e.target.value.toUpperCase())} disabled={regSubmitting} />
                          </div>
                          <div className="space-y-1.5">
                            <Label htmlFor={`vRfid${i}`}>EZ-Tag #</Label>
                            <Input id={`vRfid${i}`} placeholder="e.g. HCTR11342201" value={v.rfidTag}
                              onChange={(e) => updateVehicle(i, "rfidTag", e.target.value)} disabled={regSubmitting} />
                            {(() => {
                              const hex = ezTagToWiegand26Hex(v.rfidTag);
                              return hex ? (
                                <p className="text-xs text-muted-foreground font-mono">
                                  Wiegand&nbsp;26-bit: <span className="text-foreground font-semibold">{hex}</span>
                                </p>
                              ) : null;
                            })()}
                          </div>
                          <div className="space-y-1.5">
                            <Label htmlFor={`vToll${i}`}>Toll Tag #</Label>
                            <Input id={`vToll${i}`} placeholder="Toll Tag number" value={v.tollTagNumber}
                              onChange={(e) => updateVehicle(i, "tollTagNumber", e.target.value)} disabled={regSubmitting} />
                          </div>
                        </div>
                      </div>
                    ))}

                    <Button type="button" variant="outline" size="sm" onClick={addVehicle}
                      disabled={regSubmitting} className="gap-2">
                      <Plus className="w-4 h-4" /> Add Another Vehicle
                    </Button>
                  </div>

                  {regError && <p className="text-sm text-destructive">{regError}</p>}

                  <Button type="submit" className="w-full" disabled={regSubmitting}>
                    {regSubmitting ? "Submitting…" : "Submit Registration"}
                  </Button>
                </form>
              )}
            </CardContent>
          </Card>
        )}

        <p className="text-center text-xs text-muted-foreground pb-8">
          Harpers Preserve HOA — secure community access portal
        </p>
      </div>
    </div>
  );
}
