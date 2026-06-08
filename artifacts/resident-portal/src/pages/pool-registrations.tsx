import { useState } from "react";
import { Layout } from "@/components/layout";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Sheet, SheetContent, SheetHeader, SheetTitle,
} from "@/components/ui/sheet";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Waves, Search, Users, MoreHorizontal, Edit, Trash2, Plus, X,
  Mail, Phone, MapPin, User, Calendar, Printer,
} from "lucide-react";
import { useQuery, useQueryClient, useMutation } from "@tanstack/react-query";
import { useToast } from "@/hooks/use-toast";

interface PoolPerson {
  id: number;
  poolRegistrationId: number;
  name: string;
  relationship: string | null;
  age: string | null;
}

interface PoolRegistration {
  id: number;
  name: string;
  cellPhone: string | null;
  spouseName: string | null;
  spouseCellPhone: string | null;
  streetAddress: string;
  otherPhone: string | null;
  email1: string;
  email2: string | null;
  applicantType: string;
  createdAt: string;
  persons: PoolPerson[];
  waiverSignature: string | null;
  waiverSignedName: string | null;
  waiverSignedDate: string | null;
  waiverSignedAddress: string | null;
  waiverMinorNames: string | null;
  waiverMinorRelationship: string | null;
  waiverInitials: string | null;
  waiverInPerson: boolean;
  waiverWitnessName: string | null;
  waiverWitnessTitle: string | null;
}

interface EditPersonEntry {
  name: string;
  relationship: string;
  age: string;
}

const QUERY_KEY = ["pool-registrations"];

function usePoolRegistrations() {
  return useQuery<PoolRegistration[]>({
    queryKey: QUERY_KEY,
    queryFn: async () => {
      const res = await fetch("/api/auth/pool-registrations", { credentials: "include" });
      if (!res.ok) throw new Error("Failed to load pool registrations");
      return res.json() as Promise<PoolRegistration[]>;
    },
  });
}

function typeBadge(type: string) {
  const map: Record<string, { label: string; className: string }> = {
    resident: { label: "Resident", className: "bg-blue-100 text-blue-700 border-blue-200" },
    tenant: { label: "Tenant", className: "bg-amber-100 text-amber-700 border-amber-200" },
    guest: { label: "Guest", className: "bg-slate-100 text-slate-600 border-slate-200" },
  };
  const { label, className } = map[type] ?? { label: type, className: "" };
  return <Badge variant="outline" className={className}>{label}</Badge>;
}

function RegistrationRow({
  reg,
  onSelect,
  onEdit,
  onDelete,
}: {
  reg: PoolRegistration;
  onSelect: (r: PoolRegistration) => void;
  onEdit: (r: PoolRegistration) => void;
  onDelete: (id: number) => void;
}) {
  return (
    <TableRow
      className="hover:bg-muted/50 cursor-pointer"
      onClick={() => onSelect(reg)}
    >
      <TableCell className="font-medium">
        {reg.name}
        {reg.spouseName && (
          <span className="block text-xs text-muted-foreground">+ {reg.spouseName}</span>
        )}
      </TableCell>
      <TableCell className="text-sm">
        <div>{reg.email1}</div>
        {reg.email2 && <div className="text-muted-foreground text-xs">{reg.email2}</div>}
      </TableCell>
      <TableCell className="text-sm text-muted-foreground">{reg.streetAddress}</TableCell>
      <TableCell>
        {reg.cellPhone && <span className="text-xs text-muted-foreground">{reg.cellPhone}</span>}
      </TableCell>
      <TableCell>{typeBadge(reg.applicantType)}</TableCell>
      <TableCell className="text-center">
        {reg.persons.length > 0 ? (
          <Badge variant="secondary" className="gap-1">
            <Users className="h-3 w-3" />
            {reg.persons.length}
          </Badge>
        ) : (
          <span className="text-xs text-muted-foreground">—</span>
        )}
      </TableCell>
      <TableCell className="text-xs text-muted-foreground whitespace-nowrap">
        {new Date(reg.createdAt).toLocaleDateString(undefined, {
          year: "numeric", month: "short", day: "numeric",
        })}
      </TableCell>
      <TableCell onClick={(e) => e.stopPropagation()}>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" className="h-8 w-8">
              <MoreHorizontal className="h-4 w-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem className="cursor-pointer" onClick={() => onEdit(reg)}>
              <Edit className="h-4 w-4 mr-2" /> Edit
            </DropdownMenuItem>
            <DropdownMenuItem
              className="cursor-pointer text-destructive focus:bg-destructive/10 focus:text-destructive"
              onClick={() => onDelete(reg.id)}
            >
              <Trash2 className="h-4 w-4 mr-2" /> Delete
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </TableCell>
    </TableRow>
  );
}

function field(label: string, value: string | null | undefined) {
  return `<div class="field"><div class="field-label">${label}</div><div class="field-value">${value ?? ""}</div></div>`;
}

function checkbox(checked: boolean, label: string) {
  return `<label class="cb-label"><span class="cb">${checked ? "✓" : ""}</span>${label}</label>`;
}

function printWaiver(reg: PoolRegistration) {
  const sigHtml = reg.waiverSignature
    ? `<img src="${reg.waiverSignature}" style="max-width:340px;max-height:80px;display:block;" />`
    : `<div style="height:56px;width:340px;border-bottom:1px solid #333;"></div>`;

  const signedDate = reg.waiverSignedDate
    ? new Date(reg.waiverSignedDate + "T00:00:00").toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" })
    : "";

  const submittedDate = new Date(reg.createdAt).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" });

  const personsRows = reg.persons.length > 0
    ? reg.persons.map((p) => `<tr><td>${p.name}</td><td>${p.relationship ?? ""}</td><td>${p.age ?? ""}</td></tr>`).join("")
    : `<tr><td colspan="3" style="color:#888;font-style:italic;">No additional persons listed</td></tr>`;

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<title>Pool Registration — ${reg.name}</title>
<style>
  *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: Arial, Helvetica, sans-serif; font-size: 12px; line-height: 1.55; color: #111; background: #fff; }
  .page { padding: 44px 56px; max-width: 820px; margin: 0 auto; }
  .page-break { page-break-before: always; }
  /* Header */
  .hp-header { background: #1c4220; color: #fff; padding: 16px 28px; display: flex; align-items: center; justify-content: center; gap: 14px; margin-bottom: 22px; }
  .hp-box { border: 2px solid #86efac; padding: 3px 14px; }
  .hp-name { font-size: 17px; letter-spacing: .28em; font-weight: 700; text-transform: uppercase; font-family: Georgia, serif; }
  .hp-leaf { font-size: 22px; }
  /* Form title */
  .form-title { text-align: center; font-size: 13px; font-weight: 700; margin-bottom: 4px; }
  .form-sub { text-align: center; font-size: 11px; color: #555; margin-bottom: 18px; }
  .submitted { text-align: right; font-size: 10px; color: #777; margin-bottom: 10px; }
  /* Fields */
  .row { display: flex; gap: 20px; margin-bottom: 12px; }
  .field { flex: 1; }
  .field-label { font-size: 10px; text-transform: uppercase; letter-spacing: .06em; color: #555; margin-bottom: 2px; }
  .field-value { border-bottom: 1px solid #444; min-height: 22px; padding: 1px 2px; font-size: 12px; }
  .field-value.lg { min-height: 28px; font-size: 13px; font-weight: 600; }
  /* Applicant type */
  .type-row { display: flex; gap: 28px; margin: 10px 0 14px; align-items: center; }
  .cb-label { display: flex; align-items: center; gap: 6px; font-size: 12px; cursor: default; }
  .cb { display: inline-flex; align-items: center; justify-content: center; width: 14px; height: 14px; border: 1px solid #444; font-size: 11px; font-weight: 700; flex-shrink: 0; }
  /* Persons table */
  .persons-table { width: 100%; border-collapse: collapse; font-size: 12px; margin-top: 6px; }
  .persons-table th { background: #f3f4f6; font-weight: 600; text-align: left; padding: 5px 8px; border: 1px solid #ccc; font-size: 11px; text-transform: uppercase; letter-spacing: .04em; color: #555; }
  .persons-table td { padding: 5px 8px; border: 1px solid #ccc; }
  hr.div { border: none; border-top: 1px solid #ccc; margin: 14px 0; }
  /* Waiver text */
  .waiver-body { font-size: 11.5px; line-height: 1.6; text-align: justify; }
  .waiver-body p { margin-bottom: 9px; }
  .waiver-body ol { margin: 6px 0 10px 18px; }
  .waiver-body ol li { margin-bottom: 5px; }
  .waiver-body strong { font-weight: 700; }
  .waiver-body u { text-decoration: underline; }
  .indent-box { border: 1px solid #ccc; background: #f9fafb; padding: 10px 14px; margin: 8px 0 12px; font-style: italic; font-size: 11.5px; text-align: justify; line-height: 1.6; }
  .agree-row { display: flex; align-items: flex-start; gap: 8px; margin-top: 8px; }
  /* Section header */
  .sec-head { font-weight: 700; font-size: 12px; margin: 14px 0 6px; }
  .notice-block { font-weight: 700; font-size: 12px; text-align: justify; margin: 10px 0; }
  /* Signature area */
  .sig-block { margin: 14px 0 8px; }
  .x-mark { font-size: 18px; font-weight: 700; margin-bottom: 4px; }
  .initials-row { text-align: right; font-size: 11px; margin-top: 20px; }
  .initials-row strong { font-size: 14px; letter-spacing: .12em; }
  .page-num { text-align: center; color: #aaa; font-size: 10px; margin-top: 28px; }
  @media print {
    .page { padding: 20px 28px; }
    button { display: none !important; }
  }
</style>
</head>
<body>

<!-- ═══════════════════════════════════ PAGE 1: POOL REGISTRATION ═══════════════════════════════════ -->
<div class="page">
  <div class="submitted">Submitted: ${submittedDate}</div>

  <div class="hp-header">
    <div class="hp-box"><span class="hp-name">Harper's</span></div>
    <span class="hp-leaf">🌿</span>
    <div class="hp-box"><span class="hp-name">Preserve</span></div>
  </div>

  <div class="form-title">Harper's Preserve Community Association</div>
  <div class="form-sub">Registration Form and Usage Release Agreement</div>

  <div class="row">
    ${field("Name", reg.name)}
    ${field("Cell Phone", reg.cellPhone)}
  </div>
  <div class="row">
    ${field("Spouse's Name", reg.spouseName)}
    ${field("Spouse's Cell Phone", reg.spouseCellPhone)}
  </div>
  <div class="row">
    ${field("Street Address", reg.streetAddress)}
    ${field("Other Phone", reg.otherPhone)}
  </div>
  <div class="row">
    ${field("Email 1", reg.email1)}
    ${field("Email 2", reg.email2)}
  </div>

  <div class="field-label" style="margin-top:4px;">Check as Applicable</div>
  <div class="type-row">
    ${checkbox(reg.applicantType === "resident", "Resident")}
    ${checkbox(reg.applicantType === "tenant", "Tenant")}
    ${checkbox(reg.applicantType === "guest", "Guest of Resident or Tenant")}
  </div>

  <hr class="div" />

  <div class="sec-head">Registered Persons for Pool Access</div>
  <table class="persons-table">
    <thead><tr><th>Name</th><th>Relationship</th><th>Age</th></tr></thead>
    <tbody>${personsRows}</tbody>
  </table>

  <hr class="div" />

  <div class="sec-head">I. Authorization, Waiver, and Indemnification by Parent(s) or Legal Guardian(s)<br/><span style="font-weight:400;font-size:11px;">(Minor Child(ren) Under 18 years old)</span></div>
  <div class="waiver-body">
    <p>I, for myself, my heirs, and for any minor children listed above (each, a "User"), HOLD HARMLESS AND RELEASE <u>HARPER'S PRESERVE COMMUNITY ASSOCIATION, INC.</u> (the "Association"), and the Association's managers, agents, employees, affiliates, officers, and directors (the "Released Parties"), from any and all claims, causes of action, demands, losses, damages, expenses, and costs, including, but not limited to, any claim for personal injury or property damage, including death, arising out of or relating in any way to use of the Association's facilities or property (the "Property"), including any such claims arising out of or caused by any act or omission by the Released Parties, INCLUDING ANY NEGLIGENT ACTS BY THE RELEASED PARTIES, and <strong>AGREE TO INDEMNIFY AND HOLD HARMLESS THE RELEASED PARTIES FROM AND AGAINST ANY AND ALL LOSSES, DAMAGES, COSTS, AND LIABILITIES ARISING OUT OF OR CONNECTED WITH SUCH USER'S USE OF THE PROPERTY, <u><em>INCLUDING ANY NEGLIGENT ACT OR ACTS BY THE RELEASED PARTIES.</em></u></strong></p>
    <div class="indent-box">I have read and understand the terms of these Authorization and Waivers and have willingly signed below as my own free act, being both of lawful age and legally competent and authorized to do so.</div>
    <div class="agree-row">
      <div class="cb">✓</div>
      <span>I have read and agree to the Authorization, Waiver, and Indemnification terms above.</span>
    </div>
  </div>

  <div class="page-num">Page 1</div>
</div>

<!-- ═══════════════════════════════════ PAGE 2: CAI WAIVER ═══════════════════════════════════ -->
<div class="page page-break">
  <div class="hp-header">
    <div class="hp-box"><span class="hp-name">Harper's</span></div>
    <span class="hp-leaf">🌿</span>
    <div class="hp-box"><span class="hp-name">Preserve</span></div>
  </div>

  <div class="form-title">Harpers Preserve CAI</div>

  <div class="waiver-body">
    <p>Any individual(s) who are reported to be/or found to be in violation of any of the pool rules will be reported to the Association Board and/or the Police Department (as applicable). Infractions or repeat offenses may result in disciplinary action up to and including immediate loss of pool privileges at the discretion of the Board. The nature of the situation will be considered and action(s) toward resolution will be at the Board's discretion.</p>

    <p style="text-align:center;font-weight:700;">Please read below very carefully:</p>

    <p>By signing this document, you acknowledge that you are signing on behalf of all family members and guests. You agree to make them aware of all pool rules and will help your community by making sure these rules are followed by your family and friends. You are also acknowledging that you, your family and friends using this pool do so at their own risk. There is a real possibility that you, your family and friends could be exposed, become sick and possibly die. You agree that the Association, the Board, the Management Company and Pool Company are not responsible for your safety and wellbeing. Entering and using these facilities is at your own risk and you do so voluntarily. The Association, the Board, the Management Company and Pool Company strongly urge you to weigh the risk to yourself, your family and friends.</p>

    <p>In consideration of my participation in this activity, I agree (on behalf of myself, my heirs, executors, administrators, and assigns) to release, discharge, waive and relinquish Harpers Preserve Community Association Inc. (or its officers, agents, and employees) from any and all liabilities, claims, or actions for personal injury, property damage, or wrongful death which may arise out of my participation.</p>
  </div>

  <hr class="div" />
  <div class="notice-block">NOTICE:<br/>There is no lifeguard on duty at the pool. All persons using the pool do so at their own risk. The Harper's Preserve Community Association Inc., its Board of Directors, management company, and staff are not responsible for accidents, injuries, or loss of personal property.</div>
  <hr class="div" />

  <div class="sec-head">WAIVER AND RELEASE OF LIABILITY:</div>
  <div class="waiver-body">
    <p>By signing below, I acknowledge and agree to the following:</p>
    <ol>
      <li>I understand that swimming and pool activities involve inherent risks, including but not limited to the risk of drowning, injury, or death.</li>
      <li>I agree to abide by all posted pool rules and regulations.</li>
      <li>I certify that I am physically able to participate in swimming activities and that I am responsible for my own safety and the safety of any minors or guests in my care.</li>
      <li>I, for myself and on behalf of my heirs, assigns, personal representatives, and next of kin, hereby release, indemnify, and hold harmless Harper's Preserve Community Association Inc., its Board of Directors, management company, and staff from any and all liability, claims, demands, losses, or damages arising out of or related to my use of the pool facilities.</li>
      <li>I understand that failure to comply with pool rules may result in loss of pool privileges.</li>
    </ol>
  </div>

  ${reg.waiverMinorNames ? `<div class="waiver-body" style="margin-top:8px;"><p><em>If you are signing for a minor(s):</em></p>
    <div class="row">${field("Minor's Name(s)", reg.waiverMinorNames)}${field("Relationship to Minor", reg.waiverMinorRelationship)}</div></div>` : ""}

  <hr class="div" />

  <div class="sig-block">
    <div class="x-mark">X</div>
    ${sigHtml}
  </div>

  <div class="row" style="margin-top:10px;">
    ${field("Name (printed)", reg.waiverSignedName)}
    ${field("Date", signedDate)}
  </div>
  ${field("Address", reg.waiverSignedAddress)}

  ${reg.waiverInPerson ? `<hr class="div" style="margin-top:14px;" />
  <div class="sec-head">Witnessed by:</div>
  <div class="x-mark">X</div>
  <div class="row" style="margin-top:6px;">
    ${field("Name (printed)", reg.waiverWitnessName)}
    ${field("Title", reg.waiverWitnessTitle)}
  </div>` : ""}

  <div class="initials-row">Initials &nbsp;<strong>${reg.waiverInitials ?? ""}</strong></div>

  <div class="page-num">Page 2</div>
</div>

<script>window.onload = function() { window.print(); };</script>
</body>
</html>`;
  const blob = new Blob([html], { type: "text/html" });
  const url = URL.createObjectURL(blob);
  window.open(url, "_blank");
  setTimeout(() => URL.revokeObjectURL(url), 120_000);
}

function RegistrationDetail({
  reg,
  onEdit,
  onDelete,
}: {
  reg: PoolRegistration;
  onEdit: (r: PoolRegistration) => void;
  onDelete: (id: number) => void;
}) {
  return (
    <div className="flex flex-col h-full">
      <div className="flex-1 overflow-y-auto px-6 py-4 space-y-5">
        {/* Type + date */}
        <div className="flex items-center justify-between">
          {typeBadge(reg.applicantType)}
          <span className="text-xs text-muted-foreground flex items-center gap-1">
            <Calendar className="h-3.5 w-3.5" />
            Submitted {new Date(reg.createdAt).toLocaleDateString(undefined, {
              year: "numeric", month: "long", day: "numeric",
            })}
          </span>
        </div>

        <Separator />

        {/* Primary applicant */}
        <div className="space-y-3">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Primary Applicant</p>
          <div className="space-y-2">
            <div className="flex items-center gap-2 text-sm">
              <User className="h-4 w-4 text-muted-foreground shrink-0" />
              <span className="font-medium">{reg.name}</span>
            </div>
            <div className="flex items-center gap-2 text-sm">
              <Mail className="h-4 w-4 text-muted-foreground shrink-0" />
              <span>{reg.email1}</span>
            </div>
            {reg.email2 && (
              <div className="flex items-center gap-2 text-sm">
                <Mail className="h-4 w-4 text-muted-foreground shrink-0" />
                <span className="text-muted-foreground">{reg.email2}</span>
              </div>
            )}
            {reg.cellPhone && (
              <div className="flex items-center gap-2 text-sm">
                <Phone className="h-4 w-4 text-muted-foreground shrink-0" />
                <span>{reg.cellPhone}</span>
              </div>
            )}
            {reg.otherPhone && (
              <div className="flex items-center gap-2 text-sm">
                <Phone className="h-4 w-4 text-muted-foreground shrink-0" />
                <span className="text-muted-foreground">{reg.otherPhone} (other)</span>
              </div>
            )}
            <div className="flex items-center gap-2 text-sm">
              <MapPin className="h-4 w-4 text-muted-foreground shrink-0" />
              <span>{reg.streetAddress}</span>
            </div>
          </div>
        </div>

        {/* Spouse / co-applicant */}
        {reg.spouseName && (
          <>
            <Separator />
            <div className="space-y-3">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Spouse / Co-Applicant</p>
              <div className="space-y-2">
                <div className="flex items-center gap-2 text-sm">
                  <User className="h-4 w-4 text-muted-foreground shrink-0" />
                  <span className="font-medium">{reg.spouseName}</span>
                </div>
                {reg.spouseCellPhone && (
                  <div className="flex items-center gap-2 text-sm">
                    <Phone className="h-4 w-4 text-muted-foreground shrink-0" />
                    <span>{reg.spouseCellPhone}</span>
                  </div>
                )}
              </div>
            </div>
          </>
        )}

        {/* Pool persons */}
        <Separator />
        <div className="space-y-3">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Registered Pool Persons ({reg.persons.length})
          </p>
          {reg.persons.length === 0 ? (
            <p className="text-sm text-muted-foreground">No persons registered.</p>
          ) : (
            <div className="rounded-md border overflow-hidden">
              <table className="w-full text-sm">
                <thead className="bg-muted/40">
                  <tr>
                    <th className="text-left px-3 py-2 text-xs font-medium text-muted-foreground uppercase tracking-wide">Name</th>
                    <th className="text-left px-3 py-2 text-xs font-medium text-muted-foreground uppercase tracking-wide">Relationship</th>
                    <th className="text-left px-3 py-2 text-xs font-medium text-muted-foreground uppercase tracking-wide">Age</th>
                  </tr>
                </thead>
                <tbody>
                  {reg.persons.map((p) => (
                    <tr key={p.id} className="border-t">
                      <td className="px-3 py-2 font-medium">{p.name}</td>
                      <td className="px-3 py-2 text-muted-foreground">{p.relationship ?? "—"}</td>
                      <td className="px-3 py-2 text-muted-foreground">{p.age ?? "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* Sticky footer actions */}
      <div className="border-t px-6 py-4 flex gap-2 bg-background">
        <Button className="flex-1" variant="outline" onClick={() => onEdit(reg)}>
          <Edit className="h-4 w-4 mr-2" /> Edit
        </Button>
        <Button
          variant="outline"
          className="gap-1.5"
          onClick={() => printWaiver(reg)}
          title="Print / Save as PDF"
        >
          <Printer className="h-4 w-4" />
          <span className="text-xs">Print Waiver</span>
        </Button>
        <Button
          variant="outline"
          className="text-destructive hover:bg-destructive/10 hover:text-destructive border-destructive/30"
          onClick={() => onDelete(reg.id)}
        >
          <Trash2 className="h-4 w-4" />
        </Button>
      </div>
    </div>
  );
}

export default function PoolRegistrations() {
  const { data, isLoading } = usePoolRegistrations();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [search, setSearch] = useState("");

  const [selectedReg, setSelectedReg] = useState<PoolRegistration | null>(null);
  const [editReg, setEditReg] = useState<PoolRegistration | null>(null);
  const [deleteId, setDeleteId] = useState<number | null>(null);

  const [editName, setEditName] = useState("");
  const [editCellPhone, setEditCellPhone] = useState("");
  const [editSpouseName, setEditSpouseName] = useState("");
  const [editSpouseCellPhone, setEditSpouseCellPhone] = useState("");
  const [editStreetAddress, setEditStreetAddress] = useState("");
  const [editOtherPhone, setEditOtherPhone] = useState("");
  const [editEmail1, setEditEmail1] = useState("");
  const [editEmail2, setEditEmail2] = useState("");
  const [editApplicantType, setEditApplicantType] = useState("resident");
  const [editPersons, setEditPersons] = useState<EditPersonEntry[]>([]);

  const openEdit = (reg: PoolRegistration) => {
    setEditReg(reg);
    setEditName(reg.name);
    setEditCellPhone(reg.cellPhone ?? "");
    setEditSpouseName(reg.spouseName ?? "");
    setEditSpouseCellPhone(reg.spouseCellPhone ?? "");
    setEditStreetAddress(reg.streetAddress);
    setEditOtherPhone(reg.otherPhone ?? "");
    setEditEmail1(reg.email1);
    setEditEmail2(reg.email2 ?? "");
    setEditApplicantType(reg.applicantType);
    setEditPersons(reg.persons.map((p) => ({
      name: p.name,
      relationship: p.relationship ?? "",
      age: p.age ?? "",
    })));
  };

  const addPerson = () => setEditPersons((prev) => [...prev, { name: "", relationship: "", age: "" }]);
  const removePerson = (i: number) => setEditPersons((prev) => prev.filter((_, idx) => idx !== i));
  const updatePerson = (i: number, field: keyof EditPersonEntry, value: string) =>
    setEditPersons((prev) => prev.map((p, idx) => idx === i ? { ...p, [field]: value } : p));

  const updateMutation = useMutation({
    mutationFn: async (id: number) => {
      const res = await fetch(`/api/auth/pool-registrations/${id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          name: editName,
          cellPhone: editCellPhone,
          spouseName: editSpouseName,
          spouseCellPhone: editSpouseCellPhone,
          streetAddress: editStreetAddress,
          otherPhone: editOtherPhone,
          email1: editEmail1,
          email2: editEmail2,
          applicantType: editApplicantType,
          poolPersons: editPersons.filter((p) => p.name.trim()),
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({})) as { error?: string };
        throw new Error(err.error ?? "Failed to update");
      }
      return res.json() as Promise<PoolRegistration>;
    },
    onSuccess: (updated) => {
      queryClient.invalidateQueries({ queryKey: QUERY_KEY });
      setEditReg(null);
      // Keep the sheet open with fresh data
      if (selectedReg && selectedReg.id === updated.id) {
        setSelectedReg(updated);
      }
      toast({ title: "Registration updated" });
    },
    onError: (err: Error) => {
      toast({ title: "Failed to update", description: err.message, variant: "destructive" });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: number) => {
      const res = await fetch(`/api/auth/pool-registrations/${id}`, {
        method: "DELETE",
        credentials: "include",
      });
      if (!res.ok) throw new Error("Failed to delete");
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: QUERY_KEY });
      setDeleteId(null);
      setSelectedReg(null);
      toast({ title: "Registration deleted" });
    },
    onError: () => {
      toast({ title: "Failed to delete", variant: "destructive" });
    },
  });

  const filtered = (data ?? []).filter((r) => {
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return (
      r.name.toLowerCase().includes(q) ||
      r.email1.toLowerCase().includes(q) ||
      r.streetAddress.toLowerCase().includes(q) ||
      (r.spouseName ?? "").toLowerCase().includes(q)
    );
  });

  return (
    <Layout>
      <div className="space-y-6">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="bg-blue-100 rounded-lg p-2">
              <Waves className="h-5 w-5 text-blue-600" />
            </div>
            <div>
              <h1 className="text-2xl font-bold tracking-tight">Amenities Registrations</h1>
              <p className="text-sm text-muted-foreground">
                Harper's Preserve Community Association — amenities access submissions
              </p>
            </div>
          </div>
          {!isLoading && data && (
            <Badge variant="secondary" className="text-sm px-3 py-1">
              {data.length} {data.length === 1 ? "submission" : "submissions"}
            </Badge>
          )}
        </div>

        <Card>
          <CardHeader className="pb-3">
            <div className="flex items-center justify-between gap-4">
              <div>
                <CardTitle className="text-base">All Submissions</CardTitle>
                <CardDescription>
                  Pool registrations — not synced to UniFi
                </CardDescription>
              </div>
              <div className="relative w-64">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                <Input
                  placeholder="Search name, email, address…"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="pl-9 h-9"
                />
              </div>
            </div>
          </CardHeader>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Email</TableHead>
                  <TableHead>Address</TableHead>
                  <TableHead>Phone</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead className="text-center">Pool Persons</TableHead>
                  <TableHead>Submitted</TableHead>
                  <TableHead className="w-10" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {isLoading ? (
                  Array.from({ length: 5 }).map((_, i) => (
                    <TableRow key={i}>
                      {Array.from({ length: 8 }).map((_, j) => (
                        <TableCell key={j}><Skeleton className="h-4 w-full" /></TableCell>
                      ))}
                    </TableRow>
                  ))
                ) : filtered.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={8} className="text-center py-12 text-muted-foreground">
                      {search ? "No registrations match your search." : "No amenities registrations submitted yet."}
                    </TableCell>
                  </TableRow>
                ) : (
                  filtered.map((reg) => (
                    <RegistrationRow
                      key={reg.id}
                      reg={reg}
                      onSelect={setSelectedReg}
                      onEdit={openEdit}
                      onDelete={setDeleteId}
                    />
                  ))
                )}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      </div>

      {/* ── Detail Sheet ── */}
      <Sheet open={!!selectedReg} onOpenChange={(open) => !open && setSelectedReg(null)}>
        <SheetContent className="w-full sm:max-w-md p-0 flex flex-col">
          <SheetHeader className="px-6 py-4 border-b">
            <SheetTitle className="text-lg">{selectedReg?.name}</SheetTitle>
            {selectedReg?.spouseName && (
              <p className="text-sm text-muted-foreground">+ {selectedReg.spouseName}</p>
            )}
          </SheetHeader>
          {selectedReg && (
            <RegistrationDetail
              reg={selectedReg}
              onEdit={(r) => { openEdit(r); }}
              onDelete={(id) => setDeleteId(id)}
            />
          )}
        </SheetContent>
      </Sheet>

      {/* ── Edit Dialog ── */}
      <Dialog open={!!editReg} onOpenChange={(open) => !open && setEditReg(null)}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Edit Pool Registration</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label>Primary Name <span className="text-destructive">*</span></Label>
                <Input value={editName} onChange={(e) => setEditName(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label>Cell Phone</Label>
                <Input value={editCellPhone} onChange={(e) => setEditCellPhone(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label>Spouse / Co-Applicant Name</Label>
                <Input value={editSpouseName} onChange={(e) => setEditSpouseName(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label>Spouse Cell Phone</Label>
                <Input value={editSpouseCellPhone} onChange={(e) => setEditSpouseCellPhone(e.target.value)} />
              </div>
              <div className="space-y-1.5 sm:col-span-2">
                <Label>Street Address <span className="text-destructive">*</span></Label>
                <Input value={editStreetAddress} onChange={(e) => setEditStreetAddress(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label>Primary Email <span className="text-destructive">*</span></Label>
                <Input type="email" value={editEmail1} onChange={(e) => setEditEmail1(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label>Secondary Email</Label>
                <Input type="email" value={editEmail2} onChange={(e) => setEditEmail2(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label>Other Phone</Label>
                <Input value={editOtherPhone} onChange={(e) => setEditOtherPhone(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label>Applicant Type</Label>
                <Select value={editApplicantType} onValueChange={setEditApplicantType}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="resident">Resident</SelectItem>
                    <SelectItem value="tenant">Tenant</SelectItem>
                    <SelectItem value="guest">Guest</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <Label className="text-sm font-semibold">Registered Pool Persons</Label>
                <Button type="button" variant="outline" size="sm" onClick={addPerson} className="gap-1.5 h-7">
                  <Plus className="w-3.5 h-3.5" /> Add Person
                </Button>
              </div>
              {editPersons.length === 0 && (
                <p className="text-sm text-muted-foreground">No persons added.</p>
              )}
              {editPersons.map((p, i) => (
                <div key={i} className="grid grid-cols-[1fr_1fr_80px_32px] gap-2 items-end">
                  <div>
                    <Label className="text-xs mb-1 block">Name</Label>
                    <Input value={p.name} onChange={(e) => updatePerson(i, "name", e.target.value)} placeholder="Full name" />
                  </div>
                  <div>
                    <Label className="text-xs mb-1 block">Relationship</Label>
                    <Input value={p.relationship} onChange={(e) => updatePerson(i, "relationship", e.target.value)} placeholder="e.g. Child" />
                  </div>
                  <div>
                    <Label className="text-xs mb-1 block">Age</Label>
                    <Input value={p.age} onChange={(e) => updatePerson(i, "age", e.target.value)} placeholder="e.g. 12" />
                  </div>
                  <Button type="button" variant="ghost" size="icon" className="h-9 w-9 text-muted-foreground hover:text-destructive" onClick={() => removePerson(i)}>
                    <X className="h-4 w-4" />
                  </Button>
                </div>
              ))}
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditReg(null)}>Cancel</Button>
            <Button
              onClick={() => editReg && updateMutation.mutate(editReg.id)}
              disabled={updateMutation.isPending || !editName.trim() || !editStreetAddress.trim() || !editEmail1.trim()}
            >
              {updateMutation.isPending ? "Saving…" : "Save Changes"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Delete Confirmation ── */}
      <AlertDialog open={!!deleteId} onOpenChange={(open) => !open && setDeleteId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this registration?</AlertDialogTitle>
            <AlertDialogDescription>
              This will permanently remove the pool registration and all associated persons. This cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => deleteId && deleteMutation.mutate(deleteId)}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {deleteMutation.isPending ? "Deleting…" : "Delete Registration"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Layout>
  );
}
