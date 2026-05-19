import { useState, useEffect } from "react";
import { useLocation } from "wouter";
import { Shield, Eye, EyeOff, CheckCircle2 } from "lucide-react";
import { useAuth } from "@/contexts/auth-context";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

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

export default function Login() {
  const { user, isLoading, login, refetch } = useAuth();
  const [, navigate] = useLocation();
  const setupNeeded = useSetupNeeded();

  const [mode, setMode] = useState<Mode>("login");

  // Login / setup fields
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  // Registration fields
  const [regFirstName, setRegFirstName] = useState("");
  const [regLastName, setRegLastName] = useState("");
  const [regUnit, setRegUnit] = useState("");
  const [regAddress, setRegAddress] = useState("");
  const [regEmail, setRegEmail] = useState("");
  const [regPhone, setRegPhone] = useState("");
  const [regError, setRegError] = useState("");
  const [regSubmitting, setRegSubmitting] = useState(false);
  const [regDone, setRegDone] = useState(false);

  // Redirect if already logged in
  useEffect(() => {
    if (!isLoading && user) {
      if (user.role === "board") {
        navigate("/board");
      } else {
        navigate("/");
      }
    }
  }, [user, isLoading, navigate]);

  function switchMode(next: Mode) {
    setMode(next);
    setError("");
    setRegError("");
  }

  async function handleSetup(e: React.FormEvent) {
    e.preventDefault();
    if (!username.trim() || !password.trim() || !displayName.trim()) {
      setError("All fields are required");
      return;
    }
    if (username.length < 3) {
      setError("Username must be at least 3 characters");
      return;
    }
    if (password.length < 8) {
      setError("Password must be at least 8 characters");
      return;
    }
    setSubmitting(true);
    setError("");
    try {
      const res = await fetch("/api/auth/setup", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password, displayName }),
      });
      if (!res.ok) {
        const body = (await res.json()) as { error?: string };
        setError(body.error ?? "Setup failed");
        return;
      }
      await refetch();
      navigate("/");
    } catch {
      setError("Setup failed. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    if (!username.trim() || !password.trim()) {
      setError("Username and password are required");
      return;
    }
    setSubmitting(true);
    setError("");
    try {
      await login(username, password);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Login failed");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRegister(e: React.FormEvent) {
    e.preventDefault();
    if (!regFirstName.trim() || !regLastName.trim() || !regUnit.trim() || !regEmail.trim() || !regPhone.trim()) {
      setRegError("Please fill in all required fields.");
      return;
    }
    const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(regEmail.trim());
    if (!emailOk) {
      setRegError("Please enter a valid email address.");
      return;
    }
    setRegSubmitting(true);
    setRegError("");
    try {
      const res = await fetch("/api/auth/residents/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          firstName: regFirstName.trim(),
          lastName: regLastName.trim(),
          unitNumber: regUnit.trim(),
          address: regAddress.trim(),
          email: regEmail.trim(),
          phone: regPhone.trim(),
        }),
      });
      if (!res.ok) {
        const body = (await res.json()) as { error?: string };
        setRegError(body.error ?? "Registration failed. Please try again.");
        return;
      }
      setRegDone(true);
    } catch {
      setRegError("Registration failed. Please try again.");
    } finally {
      setRegSubmitting(false);
    }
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
    <div className="min-h-screen flex items-center justify-center bg-muted/40 p-4">
      <div className="w-full max-w-sm space-y-6">
        {/* Branding */}
        <div className="text-center space-y-2">
          <div className="flex items-center justify-center gap-2">
            <Shield className="h-8 w-8 text-primary" />
          </div>
          <h1 className="text-2xl font-bold">Harpers Preserve HOA</h1>
          <p className="text-sm text-muted-foreground">Access Management Portal</p>
        </div>

        {/* Tab switcher — only when not in first-run setup mode */}
        {!isSetup && (
          <div className="flex rounded-lg border bg-muted/50 p-1 gap-1">
            <button
              type="button"
              onClick={() => switchMode("login")}
              className={`flex-1 rounded-md py-1.5 text-sm font-medium transition-colors ${
                mode === "login"
                  ? "bg-background shadow-sm text-foreground"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              Staff Sign In
            </button>
            <button
              type="button"
              onClick={() => switchMode("register")}
              className={`flex-1 rounded-md py-1.5 text-sm font-medium transition-colors ${
                mode === "register"
                  ? "bg-background shadow-sm text-foreground"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              Resident Registration
            </button>
          </div>
        )}

        {/* ── Staff sign-in / first-run setup ── */}
        {(isSetup || mode === "login") && (
          <Card>
            <CardHeader className="pb-4">
              <CardTitle className="text-lg">
                {isSetup ? "Create Admin Account" : "Sign In"}
              </CardTitle>
              <CardDescription>
                {isSetup
                  ? "Welcome! Set up your initial staff account to get started."
                  : "Enter your credentials to access the portal."}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <form onSubmit={isSetup ? handleSetup : handleLogin} className="space-y-4">
                {isSetup && (
                  <div className="space-y-1.5">
                    <Label htmlFor="displayName">Your Name</Label>
                    <Input
                      id="displayName"
                      placeholder="e.g. Jane Smith"
                      value={displayName}
                      onChange={(e) => setDisplayName(e.target.value)}
                      autoComplete="name"
                      disabled={submitting}
                    />
                  </div>
                )}

                <div className="space-y-1.5">
                  <Label htmlFor="username">Username</Label>
                  <Input
                    id="username"
                    placeholder="username"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    autoComplete="username"
                    disabled={submitting}
                    autoFocus
                  />
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="password">Password</Label>
                  <div className="relative">
                    <Input
                      id="password"
                      type={showPassword ? "text" : "password"}
                      placeholder={isSetup ? "min. 8 characters" : "password"}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      autoComplete={isSetup ? "new-password" : "current-password"}
                      disabled={submitting}
                      className="pr-10"
                    />
                    <button
                      type="button"
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                      onClick={() => setShowPassword((v) => !v)}
                      tabIndex={-1}
                    >
                      {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>

                {error && (
                  <p className="text-sm text-destructive">{error}</p>
                )}

                <Button type="submit" className="w-full" disabled={submitting}>
                  {submitting
                    ? isSetup
                      ? "Creating account…"
                      : "Signing in…"
                    : isSetup
                      ? "Create Account & Sign In"
                      : "Sign In"}
                </Button>
              </form>
            </CardContent>
          </Card>
        )}

        {/* ── Resident self-registration ── */}
        {!isSetup && mode === "register" && (
          <Card>
            <CardHeader className="pb-4">
              <CardTitle className="text-lg">Resident Registration</CardTitle>
              <CardDescription>
                Submit your information and our staff will add you to the community access system.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {regDone ? (
                <div className="flex flex-col items-center gap-3 py-4 text-center">
                  <CheckCircle2 className="h-10 w-10 text-green-500" />
                  <div>
                    <p className="font-medium">Registration Submitted!</p>
                    <p className="text-sm text-muted-foreground mt-1">
                      Our staff will review your information and contact you to complete your community access setup.
                    </p>
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    className="mt-2"
                    onClick={() => {
                      setRegDone(false);
                      setRegFirstName(""); setRegLastName(""); setRegUnit("");
                      setRegAddress(""); setRegEmail(""); setRegPhone("");
                      switchMode("login");
                    }}
                  >
                    Back to Sign In
                  </Button>
                </div>
              ) : (
                <form onSubmit={handleRegister} className="space-y-4">
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <Label htmlFor="regFirstName">First Name <span className="text-destructive">*</span></Label>
                      <Input
                        id="regFirstName"
                        placeholder="Jane"
                        value={regFirstName}
                        onChange={(e) => setRegFirstName(e.target.value)}
                        disabled={regSubmitting}
                        autoFocus
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="regLastName">Last Name <span className="text-destructive">*</span></Label>
                      <Input
                        id="regLastName"
                        placeholder="Smith"
                        value={regLastName}
                        onChange={(e) => setRegLastName(e.target.value)}
                        disabled={regSubmitting}
                      />
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <Label htmlFor="regUnit">Unit Number <span className="text-destructive">*</span></Label>
                    <Input
                      id="regUnit"
                      placeholder="e.g. 4B or 2201"
                      value={regUnit}
                      onChange={(e) => setRegUnit(e.target.value)}
                      disabled={regSubmitting}
                    />
                  </div>

                  <div className="space-y-1.5">
                    <Label htmlFor="regAddress">Street Address</Label>
                    <Input
                      id="regAddress"
                      placeholder="123 Harpers Way"
                      value={regAddress}
                      onChange={(e) => setRegAddress(e.target.value)}
                      disabled={regSubmitting}
                    />
                  </div>

                  <div className="space-y-1.5">
                    <Label htmlFor="regEmail">Email Address <span className="text-destructive">*</span></Label>
                    <Input
                      id="regEmail"
                      type="email"
                      placeholder="jane@example.com"
                      value={regEmail}
                      onChange={(e) => setRegEmail(e.target.value)}
                      autoComplete="email"
                      disabled={regSubmitting}
                    />
                  </div>

                  <div className="space-y-1.5">
                    <Label htmlFor="regPhone">Phone Number <span className="text-destructive">*</span></Label>
                    <Input
                      id="regPhone"
                      type="tel"
                      placeholder="(555) 000-0000"
                      value={regPhone}
                      onChange={(e) => setRegPhone(e.target.value)}
                      autoComplete="tel"
                      disabled={regSubmitting}
                    />
                  </div>

                  {regError && (
                    <p className="text-sm text-destructive">{regError}</p>
                  )}

                  <Button type="submit" className="w-full" disabled={regSubmitting}>
                    {regSubmitting ? "Submitting…" : "Submit Registration"}
                  </Button>
                </form>
              )}
            </CardContent>
          </Card>
        )}

        <p className="text-center text-xs text-muted-foreground">
          Harpers Preserve HOA — secure community access portal
        </p>
      </div>
    </div>
  );
}
