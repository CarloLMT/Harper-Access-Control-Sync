import { useState, useRef } from "react";
import { useLocation } from "wouter";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Home, FileText, CheckCircle2, Upload, AlertCircle, ArrowLeft } from "lucide-react";

const MAX_FILE_SIZE = 10 * 1024 * 1024;
const ALLOWED_TYPES = ["application/pdf", "image/jpeg", "image/png", "image/webp"];

type Step = "form" | "submitting" | "success" | "error";

export default function TenantRenewal() {
  const [, navigate] = useLocation();
  const [step, setStep] = useState<Step>("form");
  const [email, setEmail] = useState("");
  const [unitNumber, setUnitNumber] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState("");
  const [serverError, setServerError] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    setFileError("");
    const picked = e.target.files?.[0] ?? null;
    if (!picked) {
      setFile(null);
      return;
    }
    if (!ALLOWED_TYPES.includes(picked.type)) {
      setFileError("Only PDF, JPEG, PNG, or WebP files are accepted.");
      setFile(null);
      return;
    }
    if (picked.size > MAX_FILE_SIZE) {
      setFileError("File must be 10 MB or smaller.");
      setFile(null);
      return;
    }
    setFile(picked);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!file) {
      setFileError("Please attach your new lease document.");
      return;
    }

    setStep("submitting");
    setServerError("");

    try {
      const fd = new FormData();
      fd.append("email", email.trim());
      fd.append("unitNumber", unitNumber.trim());
      fd.append("leaseDocument", file);

      const res = await fetch("/api/auth/tenants/renew", {
        method: "POST",
        body: fd,
      });

      const data = await res.json() as { ok?: boolean; error?: string };

      if (!res.ok) {
        setServerError(data.error ?? "Submission failed. Please try again.");
        setStep("error");
        return;
      }

      setStep("success");
    } catch {
      setServerError("A network error occurred. Please check your connection and try again.");
      setStep("error");
    }
  }

  function reset() {
    setEmail("");
    setUnitNumber("");
    setFile(null);
    setFileError("");
    setServerError("");
    if (fileRef.current) fileRef.current.value = "";
    setStep("form");
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 to-slate-100 flex flex-col">
      <header className="bg-white border-b shadow-sm">
        <div className="max-w-lg mx-auto px-4 py-4 flex items-center gap-3">
          <div className="p-2 bg-amber-100 rounded-lg">
            <Home className="h-5 w-5 text-amber-700" />
          </div>
          <div>
            <h1 className="font-semibold text-base leading-tight">Harpers Preserve HOA</h1>
            <p className="text-xs text-muted-foreground">Tenant Lease Renewal</p>
          </div>
        </div>
      </header>

      <main className="flex-1 flex items-start justify-center px-4 py-10">
        <div className="w-full max-w-lg space-y-6">
          <div>
            <button
              type="button"
              onClick={() => navigate("/tenant-portal")}
              className="flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground transition-colors"
            >
              <ArrowLeft className="h-4 w-4" />
              Back to Tenant Services
            </button>
          </div>
          {step === "success" ? (
            <Card>
              <CardContent className="pt-10 pb-8 flex flex-col items-center text-center gap-4">
                <div className="rounded-full bg-green-100 p-4">
                  <CheckCircle2 className="h-10 w-10 text-green-600" />
                </div>
                <div className="space-y-1">
                  <h2 className="text-xl font-semibold">Renewal Submitted</h2>
                  <p className="text-sm text-muted-foreground max-w-sm">
                    Your new lease document has been received and is under review. HOA staff will
                    contact you once approved. Your current access continues until your staff
                    review is complete.
                  </p>
                </div>
                <Button variant="outline" onClick={reset} className="mt-2">
                  Submit Another
                </Button>
              </CardContent>
            </Card>
          ) : (
            <>
              <div>
                <h2 className="text-2xl font-bold tracking-tight">Lease Renewal</h2>
                <p className="text-muted-foreground text-sm mt-1">
                  Submit your updated lease agreement so HOA staff can renew your community access.
                </p>
              </div>

              <Card>
                <CardHeader className="pb-3">
                  <CardTitle className="text-base">Renewal Submission</CardTitle>
                  <CardDescription>
                    Enter your registered email and property address to verify your identity, then
                    attach your new signed lease.
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <form onSubmit={(e) => void handleSubmit(e)} className="space-y-5">
                    <div className="space-y-1.5">
                      <Label htmlFor="email">
                        Email Address <span className="text-destructive">*</span>
                      </Label>
                      <Input
                        id="email"
                        type="email"
                        placeholder="your.email@example.com"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        required
                        disabled={step === "submitting"}
                        autoComplete="email"
                      />
                      <p className="text-xs text-muted-foreground">
                        Must match the email on your existing HOA account.
                      </p>
                    </div>

                    <div className="space-y-1.5">
                      <Label htmlFor="unitNumber">
                        Unit or Property Address <span className="text-destructive">*</span>
                      </Label>
                      <Input
                        id="unitNumber"
                        type="text"
                        placeholder="e.g. 123 Harpers Way or Unit 4B"
                        value={unitNumber}
                        onChange={(e) => setUnitNumber(e.target.value)}
                        required
                        disabled={step === "submitting"}
                        autoComplete="street-address"
                      />
                      <p className="text-xs text-muted-foreground">
                        Must match the property address on file with the HOA.
                      </p>
                    </div>

                    <div className="space-y-1.5">
                      <Label htmlFor="leaseDocument">
                        New Lease Document <span className="text-destructive">*</span>
                      </Label>
                      <div
                        className="flex flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed border-input bg-muted/30 px-6 py-8 cursor-pointer hover:bg-muted/50 transition-colors"
                        onClick={() => fileRef.current?.click()}
                      >
                        {file ? (
                          <>
                            <FileText className="h-8 w-8 text-green-600" />
                            <p className="text-sm font-medium text-green-700">{file.name}</p>
                            <p className="text-xs text-muted-foreground">
                              {(file.size / 1024 / 1024).toFixed(2)} MB — click to replace
                            </p>
                          </>
                        ) : (
                          <>
                            <Upload className="h-8 w-8 text-muted-foreground" />
                            <p className="text-sm font-medium">Click to upload your lease</p>
                            <p className="text-xs text-muted-foreground">
                              PDF, JPEG, PNG, or WebP — max 10 MB
                            </p>
                          </>
                        )}
                      </div>
                      <input
                        ref={fileRef}
                        id="leaseDocument"
                        type="file"
                        accept=".pdf,.jpg,.jpeg,.png,.webp"
                        className="hidden"
                        onChange={handleFileChange}
                        disabled={step === "submitting"}
                      />
                      {fileError && (
                        <p className="text-xs text-destructive flex items-center gap-1">
                          <AlertCircle className="h-3.5 w-3.5" />
                          {fileError}
                        </p>
                      )}
                    </div>

                    {step === "error" && serverError && (
                      <div className="rounded-md bg-destructive/10 border border-destructive/20 px-4 py-3 text-sm text-destructive flex items-start gap-2">
                        <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" />
                        <span>{serverError}</span>
                      </div>
                    )}

                    <Button
                      type="submit"
                      className="w-full"
                      disabled={step === "submitting" || !email || !unitNumber || !file}
                    >
                      {step === "submitting" ? "Submitting…" : "Submit Lease Renewal"}
                    </Button>
                  </form>
                </CardContent>
              </Card>

              <div className="rounded-lg border bg-amber-50 border-amber-200 px-4 py-3 text-sm text-amber-800 space-y-1">
                <p className="font-medium">What happens next?</p>
                <ul className="list-disc list-inside space-y-0.5 text-xs text-amber-700">
                  <li>HOA staff will review your new lease document.</li>
                  <li>Your gate and amenity access continues unchanged during review.</li>
                  <li>Once approved, your access is renewed for the new lease term.</li>
                  <li>Contact the HOA office if you have questions.</li>
                </ul>
              </div>
            </>
          )}
        </div>
      </main>
    </div>
  );
}
