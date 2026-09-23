import { useState, useEffect } from "react";
import { useLocation } from "wouter";
import { Shield, Eye, EyeOff, Waves, Home, UserCheck } from "lucide-react";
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
  const setupNeeded = useSetupNeeded();

  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!isLoading && user) {
      navigate(user.role === "board" ? "/board" : "/");
    }
  }, [user, isLoading, navigate]);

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

  if (isLoading || setupNeeded === null) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-muted/40">
        <div className="text-muted-foreground text-sm">Loading…</div>
      </div>
    );
  }

  const isSetup = setupNeeded;

  return (
    <div className="min-h-[100dvh] flex items-start justify-center bg-muted/40 p-4 pt-8">
      <div className="w-full max-w-sm space-y-6">
        {/* Branding */}
        <div className="text-center space-y-2">
          <Shield className="h-8 w-8 text-primary mx-auto" />
          <h1 className="text-2xl font-bold">Harpers Preserve HOA</h1>
          <p className="text-sm text-muted-foreground">Access Management Portal</p>
        </div>

        {/* Tab switcher */}
        {!isSetup && (
          <div className="grid grid-cols-2 sm:flex sm:flex-row rounded-lg border bg-muted/50 p-1 gap-1">
            <button type="button"
              className="col-span-1 sm:flex-1 rounded-md py-1.5 px-2 text-xs font-medium transition-colors bg-background shadow-sm text-foreground">
              Staff Sign In
            </button>
            <button type="button" onClick={() => navigate("/tenant-portal")}
              className="col-span-1 sm:flex-1 rounded-md py-1.5 px-2 text-xs font-medium transition-colors text-muted-foreground hover:text-foreground flex items-center justify-center gap-1">
              <Home className="h-3 w-3 shrink-0" />
              <span className="truncate">Tenant Services</span>
            </button>
            <button type="button" onClick={() => navigate("/amenities-registration")}
              className="col-span-1 sm:flex-1 rounded-md py-1.5 px-2 text-xs font-medium transition-colors text-muted-foreground hover:text-foreground flex items-center justify-center gap-1">
              <Waves className="h-3 w-3 shrink-0" />
              <span className="truncate">Amenities</span>
            </button>
            <button type="button" onClick={() => navigate("/portal")}
              className="col-span-1 sm:flex-1 rounded-md py-1.5 px-2 text-xs font-medium transition-colors text-muted-foreground hover:text-foreground flex items-center justify-center gap-1">
              <UserCheck className="h-3 w-3 shrink-0" />
              <span className="truncate">My Info</span>
            </button>
          </div>
        )}

        {/* Staff sign-in / first-run setup */}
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
                    {showPassword ? <Eye className="h-4 w-4" /> : <EyeOff className="h-4 w-4" />}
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

        <p className="text-center text-xs text-muted-foreground pb-8">
          Harpers Preserve HOA — secure community access portal
        </p>
      </div>
    </div>
  );
}
