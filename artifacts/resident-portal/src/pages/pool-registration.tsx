import { useState } from "react";
import { useLocation } from "wouter";
import { CheckCircle2, Plus, Trash2, Waves } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";

interface PoolPerson {
  name: string;
  relationship: string;
  age: string;
}

const emptyPerson = (): PoolPerson => ({ name: "", relationship: "", age: "" });

function Field({
  id, label, required, type = "text", placeholder, value, onChange, disabled,
}: {
  id: string; label: string; required?: boolean; type?: string;
  placeholder?: string; value: string; onChange: (v: string) => void;
  disabled?: boolean;
}) {
  return (
    <div className="space-y-1">
      <Label htmlFor={id} className="text-sm">
        {label}{required && <span className="text-destructive ml-0.5">*</span>}
      </Label>
      <Input
        id={id} type={type} placeholder={placeholder} value={value}
        onChange={(e) => onChange(e.target.value)} disabled={disabled}
        className="h-9"
      />
    </div>
  );
}

export default function PoolRegistration() {
  const [, navigate] = useLocation();

  const [name, setName] = useState("");
  const [cellPhone, setCellPhone] = useState("");
  const [spouseName, setSpouseName] = useState("");
  const [spouseCellPhone, setSpouseCellPhone] = useState("");
  const [streetAddress, setStreetAddress] = useState("");
  const [otherPhone, setOtherPhone] = useState("");
  const [email1, setEmail1] = useState("");
  const [email2, setEmail2] = useState("");
  const [applicantType, setApplicantType] = useState<"resident" | "tenant" | "guest">("resident");
  const [poolPersons, setPoolPersons] = useState<PoolPerson[]>([emptyPerson()]);
  const [agreed, setAgreed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);

  const updatePerson = (i: number, field: keyof PoolPerson, val: string) => {
    setPoolPersons((prev) => prev.map((p, idx) => idx === i ? { ...p, [field]: val } : p));
  };
  const addPerson = () => setPoolPersons((prev) => [...prev, emptyPerson()]);
  const removePerson = (i: number) => {
    if (poolPersons.length > 1) setPoolPersons((prev) => prev.filter((_, idx) => idx !== i));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    if (!agreed) {
      setError("You must agree to the Authorization, Waiver, and Indemnification terms before submitting.");
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch("/api/auth/pool-registration", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ name, cellPhone, spouseName, spouseCellPhone, streetAddress, otherPhone, email1, email2, applicantType, poolPersons }),
      });
      const data = await res.json() as { ok?: boolean; error?: string };
      if (!res.ok) { setError(data.error ?? "Submission failed. Please try again."); return; }
      setDone(true);
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-muted/40 flex items-start justify-center py-10 px-4">
      <div className="w-full max-w-3xl">
        {/* Back nav */}
        <div className="mb-4 flex items-center gap-4 text-sm text-muted-foreground">
          <button type="button" onClick={() => navigate("/login")} className="hover:text-foreground transition-colors">
            ← Back to Login
          </button>
          <span>·</span>
          <button type="button" onClick={() => navigate("/gate-registration")} className="hover:text-foreground transition-colors">
            Gate Registration
          </button>
        </div>

        {done ? (
          <div className="bg-white rounded-xl shadow-sm border p-10 flex flex-col items-center gap-4 text-center">
            <CheckCircle2 className="h-14 w-14 text-green-500" />
            <div>
              <p className="font-bold text-xl">Pool Registration Submitted!</p>
              <p className="text-muted-foreground mt-2 max-w-sm mx-auto text-sm">
                Your registration has been received. Our staff will review and process your pool access request.
              </p>
            </div>
            <Button variant="outline" className="mt-2" onClick={() => navigate("/login")}>
              Back to Sign In
            </Button>
          </div>
        ) : (
          <form onSubmit={handleSubmit}>
            <div className="bg-white rounded-xl shadow-sm border overflow-hidden">
              {/* Header */}
              <div className="bg-white border-b px-8 py-6 text-center">
                <div className="flex items-center justify-center gap-2 mb-1">
                  <Waves className="h-5 w-5 text-blue-600" />
                </div>
                <p className="font-bold text-base uppercase tracking-wide">
                  Harper's Preserve Community Association, Inc.
                </p>
                <p className="text-sm font-medium mt-0.5">Registration Form and Usage Release Agreement</p>
              </div>

              <div className="px-8 py-6 space-y-6">
                {/* Name + Cell Phone */}
                <div className="grid grid-cols-2 gap-x-6 gap-y-4">
                  <Field id="name" label="Name" required value={name} onChange={setName} disabled={submitting} placeholder="Full name" />
                  <Field id="cellPhone" label="Cell Phone" value={cellPhone} onChange={setCellPhone} disabled={submitting} placeholder="(555) 000-0000" type="tel" />
                  <Field id="spouseName" label="Spouse's Name" value={spouseName} onChange={setSpouseName} disabled={submitting} placeholder="Full name" />
                  <Field id="spouseCellPhone" label="Cell Phone" value={spouseCellPhone} onChange={setSpouseCellPhone} disabled={submitting} placeholder="(555) 000-0000" type="tel" />
                </div>

                {/* Street Address + Other Phone */}
                <div className="space-y-1">
                  <Label htmlFor="streetAddress" className="text-sm">
                    Street Address<span className="text-destructive ml-0.5">*</span>
                  </Label>
                  <div className="grid grid-cols-[1fr_auto] gap-3 items-end">
                    <Input
                      id="streetAddress" value={streetAddress} onChange={(e) => setStreetAddress(e.target.value)}
                      placeholder="123 Harpers Preserve Blvd" disabled={submitting} className="h-9"
                    />
                    <div className="flex items-center gap-2">
                      <Label htmlFor="otherPhone" className="text-sm whitespace-nowrap">Other Phone</Label>
                      <Input
                        id="otherPhone" value={otherPhone} onChange={(e) => setOtherPhone(e.target.value)}
                        placeholder="(555) 000-0000" disabled={submitting} className="h-9 w-40" type="tel"
                      />
                    </div>
                  </div>
                </div>

                {/* Email 1 + Email 2 */}
                <div className="grid grid-cols-2 gap-x-6">
                  <Field id="email1" label="Email 1" required type="email" value={email1} onChange={setEmail1} disabled={submitting} placeholder="name@example.com" />
                  <Field id="email2" label="Email 2" type="email" value={email2} onChange={setEmail2} disabled={submitting} placeholder="spouse@example.com" />
                </div>

                {/* Check as Applicable */}
                <div>
                  <Label className="text-sm font-medium">Check as Applicable</Label>
                  <div className="flex items-center gap-6 mt-2">
                    {(["resident", "tenant", "guest"] as const).map((type) => (
                      <label key={type} className="flex items-center gap-2 cursor-pointer select-none">
                        <input
                          type="radio" name="applicantType" value={type}
                          checked={applicantType === type}
                          onChange={() => setApplicantType(type)}
                          disabled={submitting}
                          className="h-4 w-4 accent-blue-600"
                        />
                        <span className="text-sm capitalize">
                          {type === "guest" ? "Guest of Resident or Tenant" : type.charAt(0).toUpperCase() + type.slice(1)}
                        </span>
                      </label>
                    ))}
                  </div>
                </div>

                <Separator />

                {/* Pool Access Persons */}
                <div>
                  <div className="flex items-center justify-between mb-3">
                    <p className="font-semibold text-sm">Registered Person for Pool Access</p>
                    <Button type="button" variant="outline" size="sm" onClick={addPerson} disabled={submitting} className="gap-1.5">
                      <Plus className="h-3.5 w-3.5" /> Add Person
                    </Button>
                  </div>
                  <div className="space-y-3">
                    {/* Header row */}
                    <div className="grid grid-cols-[1fr_1fr_6rem_2rem] gap-3 px-1">
                      <span className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Name</span>
                      <span className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Relationship</span>
                      <span className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Age</span>
                      <span />
                    </div>
                    {poolPersons.map((person, i) => (
                      <div key={i} className="grid grid-cols-[1fr_1fr_6rem_2rem] gap-3 items-center">
                        <Input
                          value={person.name} onChange={(e) => updatePerson(i, "name", e.target.value)}
                          placeholder="Full name" disabled={submitting} className="h-9"
                        />
                        <Input
                          value={person.relationship} onChange={(e) => updatePerson(i, "relationship", e.target.value)}
                          placeholder="e.g. Child, Spouse" disabled={submitting} className="h-9"
                        />
                        <Input
                          value={person.age} onChange={(e) => updatePerson(i, "age", e.target.value)}
                          placeholder="Age" disabled={submitting} className="h-9"
                        />
                        <Button
                          type="button" variant="ghost" size="icon"
                          onClick={() => removePerson(i)}
                          disabled={submitting || poolPersons.length <= 1}
                          className="h-8 w-8 text-muted-foreground hover:text-destructive"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    ))}
                  </div>
                </div>

                <Separator />

                {/* Waiver text */}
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

                  {/* Acknowledgment */}
                  <div className="border rounded-md p-4 bg-muted/30">
                    <p className="italic text-justify leading-relaxed">
                      I have read and understand the terms of these Authorization and Waivers and have willingly signed below as my own free act,
                      being both of lawful age and legally competent and authorized to do so.
                    </p>
                  </div>

                  {/* Agreement checkbox */}
                  <label className="flex items-start gap-3 cursor-pointer select-none group">
                    <input
                      type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)}
                      disabled={submitting} className="mt-0.5 h-4 w-4 accent-blue-600 flex-shrink-0"
                    />
                    <span className="text-sm group-hover:text-foreground transition-colors">
                      I have read and agree to the Authorization, Waiver, and Indemnification terms above.
                    </span>
                  </label>
                </div>

                {error && (
                  <p className="text-sm text-destructive bg-destructive/10 border border-destructive/20 rounded-md px-3 py-2">
                    {error}
                  </p>
                )}

                {/* Actions */}
                <div className="flex flex-col sm:flex-row gap-3 pt-2">
                  <Button type="submit" disabled={submitting} className="flex-1 bg-blue-600 hover:bg-blue-700 text-white">
                    {submitting ? "Submitting…" : "Submit Pool Registration"}
                  </Button>
                  <Button type="button" variant="outline" onClick={() => navigate("/login")} disabled={submitting}>
                    Back to Sign In
                  </Button>
                </div>
              </div>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
