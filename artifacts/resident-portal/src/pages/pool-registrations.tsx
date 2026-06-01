import { useState } from "react";
import { Layout } from "@/components/layout";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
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
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Waves, Search, ChevronDown, ChevronRight, Users,
  MoreHorizontal, Edit, Trash2, Plus, X,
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
  onEdit,
  onDelete,
}: {
  reg: PoolRegistration;
  onEdit: (r: PoolRegistration) => void;
  onDelete: (id: number) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const hasPeople = reg.persons.length > 0;

  return (
    <>
      <TableRow className="hover:bg-muted/50">
        <TableCell className="w-8 cursor-pointer" onClick={() => setExpanded((v) => !v)}>
          {hasPeople ? (
            expanded
              ? <ChevronDown className="h-4 w-4 text-muted-foreground" />
              : <ChevronRight className="h-4 w-4 text-muted-foreground" />
          ) : (
            <span className="w-4 block" />
          )}
        </TableCell>
        <TableCell className="font-medium cursor-pointer" onClick={() => setExpanded((v) => !v)}>
          {reg.name}
          {reg.spouseName && (
            <span className="block text-xs text-muted-foreground">+ {reg.spouseName}</span>
          )}
        </TableCell>
        <TableCell className="text-sm cursor-pointer" onClick={() => setExpanded((v) => !v)}>
          <div>{reg.email1}</div>
          {reg.email2 && <div className="text-muted-foreground text-xs">{reg.email2}</div>}
        </TableCell>
        <TableCell className="text-sm text-muted-foreground cursor-pointer" onClick={() => setExpanded((v) => !v)}>
          {reg.streetAddress}
        </TableCell>
        <TableCell className="cursor-pointer" onClick={() => setExpanded((v) => !v)}>
          {reg.cellPhone && <span className="text-xs text-muted-foreground">{reg.cellPhone}</span>}
        </TableCell>
        <TableCell className="cursor-pointer" onClick={() => setExpanded((v) => !v)}>
          {typeBadge(reg.applicantType)}
        </TableCell>
        <TableCell className="text-center cursor-pointer" onClick={() => setExpanded((v) => !v)}>
          {hasPeople ? (
            <Badge variant="secondary" className="gap-1">
              <Users className="h-3 w-3" />
              {reg.persons.length}
            </Badge>
          ) : (
            <span className="text-xs text-muted-foreground">—</span>
          )}
        </TableCell>
        <TableCell className="text-xs text-muted-foreground whitespace-nowrap cursor-pointer" onClick={() => setExpanded((v) => !v)}>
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

      {expanded && hasPeople && (
        <TableRow className="bg-muted/20 hover:bg-muted/20">
          <TableCell />
          <TableCell colSpan={8} className="pb-4 pt-2">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-2">
              Registered Persons for Pool Access
            </p>
            <div className="rounded-md border bg-white overflow-hidden">
              <table className="w-full text-sm">
                <thead className="bg-muted/40">
                  <tr>
                    <th className="text-left px-4 py-2 text-xs font-medium text-muted-foreground uppercase tracking-wide">Name</th>
                    <th className="text-left px-4 py-2 text-xs font-medium text-muted-foreground uppercase tracking-wide">Relationship</th>
                    <th className="text-left px-4 py-2 text-xs font-medium text-muted-foreground uppercase tracking-wide">Age</th>
                  </tr>
                </thead>
                <tbody>
                  {reg.persons.map((p) => (
                    <tr key={p.id} className="border-t">
                      <td className="px-4 py-2">{p.name}</td>
                      <td className="px-4 py-2 text-muted-foreground">{p.relationship ?? "—"}</td>
                      <td className="px-4 py-2 text-muted-foreground">{p.age ?? "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </TableCell>
        </TableRow>
      )}
    </>
  );
}

export default function PoolRegistrations() {
  const { data, isLoading } = usePoolRegistrations();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [search, setSearch] = useState("");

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
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: QUERY_KEY });
      setEditReg(null);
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
              <h1 className="text-2xl font-bold tracking-tight">Pool Registrations</h1>
              <p className="text-sm text-muted-foreground">
                Harper's Preserve Community Association — pool access submissions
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
                  <TableHead className="w-8" />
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
                      {Array.from({ length: 9 }).map((_, j) => (
                        <TableCell key={j}><Skeleton className="h-4 w-full" /></TableCell>
                      ))}
                    </TableRow>
                  ))
                ) : filtered.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={9} className="text-center py-12 text-muted-foreground">
                      {search ? "No registrations match your search." : "No pool registrations submitted yet."}
                    </TableCell>
                  </TableRow>
                ) : (
                  filtered.map((reg) => (
                    <RegistrationRow
                      key={reg.id}
                      reg={reg}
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
