import { useState } from "react";
import {
  useGetResident, getGetResidentQueryKey,
  useUpdateResident,
  useSyncResident,
  useListResidentVehicles, getListResidentVehiclesQueryKey,
  useCreateVehicle, useDeleteVehicle,
  useListResidentCredentials, getListResidentCredentialsQueryKey,
  useCreateCredential, useDeleteCredential,
  useListResidentAccessPolicies, getListResidentAccessPoliciesQueryKey,
  useListAccessPolicies,
  useAssignAccessPolicy,
  useUnassignAccessPolicy,
  useListResidentSiteAccess, getListResidentSiteAccessQueryKey,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { Sheet, SheetContent, SheetHeader } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import {
  Binoculars, Settings, RefreshCw, Trash2, Plus, Car,
  CreditCard, Smartphone, Hash, Shield, CheckCircle2,
  XCircle, Clock, Server, ExternalLink, ChevronRight,
} from "lucide-react";
import { Link } from "wouter";

interface ResidentSheetProps {
  residentId: number | null;
  onClose: () => void;
}

type TabId = "overview" | "sites" | "edit";

function initials(first: string, last: string) {
  return `${first.charAt(0)}${last.charAt(0)}`.toUpperCase();
}

function avatarColor(name: string) {
  const colors = [
    "bg-blue-500", "bg-teal-500", "bg-violet-500", "bg-rose-500",
    "bg-amber-500", "bg-emerald-500", "bg-cyan-500", "bg-indigo-500",
  ];
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = name.charCodeAt(i) + ((hash << 5) - hash);
  return colors[Math.abs(hash) % colors.length];
}

function syncBadge(status: string) {
  switch (status) {
    case "synced": return "bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-300";
    case "pending": return "bg-yellow-100 text-yellow-800 dark:bg-yellow-900/30 dark:text-yellow-300";
    case "error": return "bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-300";
    default: return "bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-300";
  }
}

function credIcon(type: string) {
  switch (type) {
    case "nfc": return <CreditCard className="w-4 h-4" />;
    case "mobile_app": return <Smartphone className="w-4 h-4" />;
    case "pin": return <Hash className="w-4 h-4" />;
    default: return <Shield className="w-4 h-4" />;
  }
}

export function ResidentSheet({ residentId, onClose }: ResidentSheetProps) {
  const [activeTab, setActiveTab] = useState<TabId>("overview");
  const [isAddVehicleOpen, setIsAddVehicleOpen] = useState(false);
  const [isAddCredentialOpen, setIsAddCredentialOpen] = useState(false);
  const [isAssignPolicyOpen, setIsAssignPolicyOpen] = useState(false);
  const [formData, setFormData] = useState<Record<string, string>>({});
  const { toast } = useToast();
  const qc = useQueryClient();

  const id = residentId ?? 0;
  const enabled = !!residentId;

  const { data: resident, isLoading } = useGetResident(id, {
    query: { enabled, queryKey: getGetResidentQueryKey(id) },
  });
  const { data: vehicles } = useListResidentVehicles(id, {
    query: { enabled, queryKey: getListResidentVehiclesQueryKey(id) },
  });
  const { data: credentials } = useListResidentCredentials(id, {
    query: { enabled, queryKey: getListResidentCredentialsQueryKey(id) },
  });
  const { data: assignedPolicies } = useListResidentAccessPolicies(id, {
    query: { enabled, queryKey: getListResidentAccessPoliciesQueryKey(id) },
  });
  const { data: allPolicies } = useListAccessPolicies();
  const { data: siteAccess } = useListResidentSiteAccess(id, {
    query: { enabled, queryKey: getListResidentSiteAccessQueryKey(id) },
  });

  const updateMutation = useUpdateResident();
  const syncMutation = useSyncResident();
  const createVehicle = useCreateVehicle();
  const deleteVehicle = useDeleteVehicle();
  const createCredential = useCreateCredential();
  const deleteCredential = useDeleteCredential();
  const assignPolicy = useAssignAccessPolicy();
  const unassignPolicy = useUnassignAccessPolicy();

  const unassignedPolicies = allPolicies?.filter(p => !assignedPolicies?.some(ap => ap.policyId === p.id)) ?? [];

  const startEdit = () => {
    if (!resident) return;
    setFormData({
      firstName: resident.firstName ?? "",
      lastName: resident.lastName ?? "",
      email: resident.email ?? "",
      phone: resident.phone ?? "",
      unitNumber: resident.unitNumber ?? "",
      address: resident.address ?? "",
      notes: resident.notes ?? "",
      role: resident.role ?? "resident",
    });
    setActiveTab("edit");
  };

  const handleSave = async () => {
    try {
      await updateMutation.mutateAsync({ id, data: formData as any });
      qc.invalidateQueries({ queryKey: getGetResidentQueryKey(id) });
      toast({ title: "Profile saved" });
      setActiveTab("overview");
    } catch {
      toast({ title: "Failed to save", variant: "destructive" });
    }
  };

  const handleSync = async () => {
    try {
      await syncMutation.mutateAsync({ id });
      qc.invalidateQueries({ queryKey: getGetResidentQueryKey(id) });
      qc.invalidateQueries({ queryKey: getListResidentSiteAccessQueryKey(id) });
      toast({ title: "Synced to UniFi" });
    } catch {
      toast({ title: "Sync failed", variant: "destructive" });
    }
  };

  const handleAddVehicle = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    try {
      await createVehicle.mutateAsync({
        residentId: id,
        data: {
          licensePlate: fd.get("licensePlate") as string,
          make: fd.get("make") as string,
          model: fd.get("model") as string,
          color: fd.get("color") as string,
          state: fd.get("state") as string,
        },
      });
      qc.invalidateQueries({ queryKey: getListResidentVehiclesQueryKey(id) });
      setIsAddVehicleOpen(false);
      toast({ title: "Vehicle added" });
    } catch {
      toast({ title: "Failed to add vehicle", variant: "destructive" });
    }
  };

  const handleAddCredential = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const type = fd.get("type") as any;
    try {
      await createCredential.mutateAsync({
        residentId: id,
        data: {
          type,
          label: fd.get("label") as string,
          pinValue: type === "pin" ? fd.get("pinValue") as string : undefined,
          nfcToken: type === "nfc" ? fd.get("nfcToken") as string : undefined,
        },
      });
      qc.invalidateQueries({ queryKey: getListResidentCredentialsQueryKey(id) });
      setIsAddCredentialOpen(false);
      toast({ title: "Credential added" });
    } catch {
      toast({ title: "Failed to add credential", variant: "destructive" });
    }
  };

  const handleAssignPolicy = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const policyId = parseInt(fd.get("policyId") as string, 10);
    if (!policyId) return;
    try {
      await assignPolicy.mutateAsync({ id, data: { policyId } });
      qc.invalidateQueries({ queryKey: getListResidentAccessPoliciesQueryKey(id) });
      setIsAssignPolicyOpen(false);
      toast({ title: "Policy assigned" });
    } catch {
      toast({ title: "Failed to assign policy", variant: "destructive" });
    }
  };

  const tabs: { id: TabId; icon: React.ReactNode; label: string }[] = [
    { id: "overview", icon: <Binoculars className="w-5 h-5" />, label: "Overview" },
    { id: "sites", icon: <Server className="w-5 h-5" />, label: "Sites" },
    { id: "edit", icon: <Settings className="w-5 h-5" />, label: "Edit" },
  ];

  const fullName = resident ? `${resident.firstName} ${resident.lastName}` : "";
  const color = resident ? avatarColor(fullName) : "bg-gray-400";

  return (
    <Sheet open={!!residentId} onOpenChange={(open) => { if (!open) onClose(); }}>
      <SheetContent
        side="right"
        className="w-full sm:w-[420px] p-0 flex flex-col overflow-hidden"
        onOpenAutoFocus={(e) => e.preventDefault()}
      >
        {/* ── Header: name + close ── */}
        <SheetHeader className="border-b px-4 pt-4 pb-0">
          {isLoading ? (
            <Skeleton className="h-6 w-40 mb-3" />
          ) : (
            <div className="flex items-center justify-between mb-3">
              <h2 className="font-semibold text-base truncate">{fullName}</h2>
              <Link href={`/residents/${id}`} onClick={onClose}>
                <Button variant="ghost" size="icon" className="h-7 w-7 shrink-0" title="Open full page">
                  <ExternalLink className="w-4 h-4" />
                </Button>
              </Link>
            </div>
          )}

          {/* Icon tabs */}
          <div className="flex gap-1">
            {tabs.map((t) => (
              <button
                key={t.id}
                onClick={() => setActiveTab(t.id)}
                title={t.label}
                className={`flex items-center gap-1.5 px-3 py-2 text-sm border-b-2 transition-colors ${
                  activeTab === t.id
                    ? "border-primary text-primary"
                    : "border-transparent text-muted-foreground hover:text-foreground"
                }`}
              >
                {t.icon}
                <span className="hidden sm:inline text-xs font-medium">{t.label}</span>
              </button>
            ))}
          </div>
        </SheetHeader>

        {/* ── Scrollable body ── */}
        <div className="flex-1 overflow-y-auto">
          {isLoading ? (
            <div className="p-4 space-y-4">
              <Skeleton className="h-16 w-full" />
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-8 w-full" />
            </div>
          ) : !resident ? (
            <div className="p-8 text-center text-muted-foreground">Resident not found</div>
          ) : (
            <>
              {/* ══ OVERVIEW TAB ══ */}
              {activeTab === "overview" && (
                <div className="divide-y">
                  {/* Avatar + name block */}
                  <div className="px-4 py-4 flex items-center gap-3">
                    <div className={`w-12 h-12 rounded-lg ${color} flex items-center justify-center text-white font-bold text-lg shrink-0`}>
                      {initials(resident.firstName, resident.lastName)}
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="font-semibold text-sm truncate">{fullName}</p>
                      <div className="flex items-center gap-2 mt-0.5 flex-wrap">
                        <Badge
                          variant="outline"
                          className={`text-xs border-none ${syncBadge(resident.syncStatus)} capitalize`}
                        >
                          {resident.syncStatus === "synced"
                            ? "Active"
                            : resident.syncStatus.replace("_", " ")}
                        </Badge>
                        {resident.syncError && resident.syncStatus === "error" && (
                          <span className="text-xs text-destructive truncate max-w-[180px]" title={resident.syncError}>
                            {resident.syncError}
                          </span>
                        )}
                      </div>
                    </div>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="shrink-0 h-8 w-8"
                      onClick={handleSync}
                      disabled={syncMutation.isPending}
                      title="Sync to UniFi"
                    >
                      <RefreshCw className={`w-4 h-4 ${syncMutation.isPending ? "animate-spin" : ""}`} />
                    </Button>
                  </div>

                  {/* Info rows */}
                  <div className="px-4 py-3 space-y-2.5">
                    <InfoRow label="Email" value={resident.email || "—"} />
                    <InfoRow label="Phone" value={resident.phone || "—"} />
                    <InfoRow label="Unit" value={resident.unitNumber || "—"} />
                    <InfoRow label="Role" value={
                      <Badge variant="secondary" className="capitalize text-xs">{resident.role}</Badge>
                    } />
                    {resident.address && <InfoRow label="Address" value={resident.address} />}
                  </div>

                  {/* Credentials summary */}
                  <div className="px-4 py-3">
                    <div className="flex items-center justify-between mb-2">
                      <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider">Credentials</p>
                      <button onClick={() => setActiveTab("edit")} className="text-xs text-primary hover:underline">Manage</button>
                    </div>
                    {!credentials || credentials.length === 0 ? (
                      <p className="text-sm text-muted-foreground">None assigned</p>
                    ) : (
                      <div className="space-y-1.5">
                        {credentials.map(c => (
                          <div key={c.id} className="flex items-center gap-2 text-sm">
                            <span className="text-muted-foreground">{credIcon(c.type)}</span>
                            <span className="capitalize">{c.type.replace("_", " ")}</span>
                            {c.label && <span className="text-muted-foreground text-xs">· {c.label}</span>}
                            {c.type === "pin" && <span className="font-mono text-muted-foreground text-xs ml-auto">••••••</span>}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Access policies summary */}
                  <div className="px-4 py-3">
                    <div className="flex items-center justify-between mb-2">
                      <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider">Access Policies</p>
                      <button onClick={() => setActiveTab("edit")} className="text-xs text-primary hover:underline">Manage</button>
                    </div>
                    {!assignedPolicies || assignedPolicies.length === 0 ? (
                      <p className="text-sm text-muted-foreground">None assigned</p>
                    ) : (
                      <div className="space-y-1.5">
                        {assignedPolicies.map(ap => (
                          <div key={ap.policyId} className="flex items-center gap-2 text-sm">
                            <Shield className="w-4 h-4 text-muted-foreground shrink-0" />
                            <span>{ap.policy?.name ?? `Policy #${ap.policyId}`}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Vehicles summary */}
                  {vehicles && vehicles.length > 0 && (
                    <div className="px-4 py-3">
                      <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider mb-2">Vehicles</p>
                      <div className="space-y-1.5">
                        {vehicles.map(v => (
                          <div key={v.id} className="flex items-center gap-2 text-sm">
                            <Car className="w-4 h-4 text-muted-foreground shrink-0" />
                            <span className="font-mono font-medium">{v.licensePlate}</span>
                            <span className="text-muted-foreground text-xs capitalize">{v.color} {v.make} {v.model}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Dates */}
                  <div className="px-4 py-3 space-y-2">
                    <InfoRow label="Added on" value={new Date(resident.createdAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })} />
                    {resident.syncedAt && (
                      <InfoRow label="Last Synced" value={new Date(resident.syncedAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })} />
                    )}
                    {resident.notes && (
                      <div>
                        <p className="text-xs text-muted-foreground mb-1">Notes</p>
                        <p className="text-sm bg-muted rounded-md px-3 py-2">{resident.notes}</p>
                      </div>
                    )}
                  </div>

                  {/* Edit CTA */}
                  <div className="px-4 py-3">
                    <Button variant="outline" size="sm" className="w-full" onClick={startEdit}>
                      <Settings className="w-4 h-4 mr-2" /> Edit Profile
                    </Button>
                  </div>
                </div>
              )}

              {/* ══ SITES TAB ══ */}
              {activeTab === "sites" && (
                <div className="divide-y">
                  <div className="px-4 py-3">
                    <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider">UniFi Site Access</p>
                  </div>
                  {!siteAccess || siteAccess.length === 0 ? (
                    <div className="px-4 py-8 text-center text-muted-foreground text-sm">
                      <Server className="w-8 h-8 mx-auto mb-2 opacity-40" />
                      No sites configured
                    </div>
                  ) : (
                    siteAccess.map(entry => {
                      const s = entry.syncStatus;
                      return (
                        <div key={entry.siteId} className="px-4 py-3 flex items-start gap-3">
                          <div className="mt-0.5 shrink-0">
                            {s === "synced" ? <CheckCircle2 className="w-5 h-5 text-green-500" />
                              : s === "error" ? <XCircle className="w-5 h-5 text-red-500" />
                              : s === "pending" ? <Clock className="w-5 h-5 text-yellow-500" />
                              : <div className="w-5 h-5 rounded-full border-2 border-muted-foreground/30" />}
                          </div>
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <p className="text-sm font-medium">{entry.site.name}</p>
                              <Badge variant="outline" className={`text-xs border-none capitalize ${syncBadge(s)}`}>
                                {s.replace("_", " ")}
                              </Badge>
                            </div>
                            <p className="text-xs text-muted-foreground mt-0.5">{entry.site.host}:{entry.site.port}</p>
                            {s === "synced" && entry.syncedAt && (
                              <p className="text-xs text-muted-foreground">
                                Last synced: {new Date(entry.syncedAt).toLocaleString()}
                              </p>
                            )}
                            {s === "error" && entry.syncError && (
                              <p className="text-xs text-red-600 dark:text-red-400 mt-1">{entry.syncError}</p>
                            )}
                          </div>
                        </div>
                      );
                    })
                  )}
                  <div className="px-4 py-3">
                    <Button variant="outline" size="sm" className="w-full" onClick={handleSync} disabled={syncMutation.isPending}>
                      <RefreshCw className={`w-4 h-4 mr-2 ${syncMutation.isPending ? "animate-spin" : ""}`} />
                      Sync to All Sites
                    </Button>
                  </div>
                </div>
              )}

              {/* ══ EDIT TAB ══ */}
              {activeTab === "edit" && (
                <div className="divide-y">
                  {/* Profile fields */}
                  <div className="px-4 py-4 space-y-3">
                    <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider">Profile</p>
                    <div className="grid grid-cols-2 gap-3">
                      <div className="space-y-1">
                        <Label className="text-xs">First Name</Label>
                        <Input
                          value={formData.firstName ?? resident.firstName}
                          onChange={e => setFormData(f => ({ ...f, firstName: e.target.value }))}
                          className="h-8 text-sm"
                        />
                      </div>
                      <div className="space-y-1">
                        <Label className="text-xs">Last Name</Label>
                        <Input
                          value={formData.lastName ?? resident.lastName}
                          onChange={e => setFormData(f => ({ ...f, lastName: e.target.value }))}
                          className="h-8 text-sm"
                        />
                      </div>
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs">Email</Label>
                      <Input
                        value={formData.email ?? resident.email ?? ""}
                        onChange={e => setFormData(f => ({ ...f, email: e.target.value }))}
                        type="email"
                        className="h-8 text-sm"
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div className="space-y-1">
                        <Label className="text-xs">Phone</Label>
                        <Input
                          value={formData.phone ?? resident.phone ?? ""}
                          onChange={e => setFormData(f => ({ ...f, phone: e.target.value }))}
                          className="h-8 text-sm"
                        />
                      </div>
                      <div className="space-y-1">
                        <Label className="text-xs">Unit #</Label>
                        <Input
                          value={formData.unitNumber ?? resident.unitNumber ?? ""}
                          onChange={e => setFormData(f => ({ ...f, unitNumber: e.target.value }))}
                          className="h-8 text-sm"
                        />
                      </div>
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs">Role</Label>
                      <Select
                        value={formData.role ?? resident.role}
                        onValueChange={v => setFormData(f => ({ ...f, role: v }))}
                      >
                        <SelectTrigger className="h-8 text-sm">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="resident">Resident</SelectItem>
                          <SelectItem value="staff">Staff</SelectItem>
                          <SelectItem value="vendor">Vendor</SelectItem>
                          <SelectItem value="guest">Guest</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs">Address</Label>
                      <Input
                        value={formData.address ?? resident.address ?? ""}
                        onChange={e => setFormData(f => ({ ...f, address: e.target.value }))}
                        className="h-8 text-sm"
                      />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs">Notes</Label>
                      <Input
                        value={formData.notes ?? resident.notes ?? ""}
                        onChange={e => setFormData(f => ({ ...f, notes: e.target.value }))}
                        className="h-8 text-sm"
                      />
                    </div>
                    <div className="flex gap-2 pt-1">
                      <Button size="sm" onClick={handleSave} disabled={updateMutation.isPending} className="flex-1">
                        Save Changes
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setActiveTab("overview")}>
                        Cancel
                      </Button>
                    </div>
                  </div>

                  {/* Credentials section */}
                  <div className="px-4 py-4">
                    <div className="flex items-center justify-between mb-3">
                      <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider">Credentials</p>
                      <Dialog open={isAddCredentialOpen} onOpenChange={setIsAddCredentialOpen}>
                        <DialogTrigger asChild>
                          <Button variant="ghost" size="icon" className="h-6 w-6">
                            <Plus className="w-4 h-4" />
                          </Button>
                        </DialogTrigger>
                        <DialogContent>
                          <form onSubmit={handleAddCredential}>
                            <DialogHeader>
                              <DialogTitle>Add Credential</DialogTitle>
                              <DialogDescription>Assign a new access credential to {resident.firstName}.</DialogDescription>
                            </DialogHeader>
                            <div className="grid gap-4 py-4">
                              <div className="space-y-2">
                                <Label>Type</Label>
                                <Select name="type" defaultValue="pin">
                                  <SelectTrigger><SelectValue /></SelectTrigger>
                                  <SelectContent>
                                    <SelectItem value="pin">PIN Code</SelectItem>
                                    <SelectItem value="nfc">NFC Card / Fob</SelectItem>
                                    <SelectItem value="mobile_app">Mobile App</SelectItem>
                                  </SelectContent>
                                </Select>
                              </div>
                              <div className="space-y-2">
                                <Label>Label</Label>
                                <Input name="label" placeholder="Main PIN" required />
                              </div>
                              <div className="space-y-2">
                                <Label>Value (PIN or NFC token)</Label>
                                <Input name="pinValue" placeholder="1234" />
                              </div>
                            </div>
                            <DialogFooter>
                              <Button type="submit" disabled={createCredential.isPending}>Add</Button>
                            </DialogFooter>
                          </form>
                        </DialogContent>
                      </Dialog>
                    </div>
                    {!credentials || credentials.length === 0 ? (
                      <p className="text-sm text-muted-foreground">No credentials assigned</p>
                    ) : (
                      <div className="space-y-1.5">
                        {credentials.map(c => (
                          <div key={c.id} className="flex items-center gap-2 text-sm py-1">
                            <span className="text-muted-foreground shrink-0">{credIcon(c.type)}</span>
                            <span className="flex-1 capitalize">{c.type.replace("_", " ")}
                              {c.label && <span className="text-muted-foreground ml-1 text-xs">({c.label})</span>}
                            </span>
                            {c.type === "pin" && <span className="font-mono text-muted-foreground text-xs">••••••</span>}
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-6 w-6 text-destructive hover:bg-destructive/10 hover:text-destructive shrink-0"
                              onClick={async () => {
                                await deleteCredential.mutateAsync({ id: c.id });
                                qc.invalidateQueries({ queryKey: getListResidentCredentialsQueryKey(id) });
                                toast({ title: "Credential removed" });
                              }}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </Button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Vehicles section */}
                  <div className="px-4 py-4">
                    <div className="flex items-center justify-between mb-3">
                      <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider">Vehicles</p>
                      <Dialog open={isAddVehicleOpen} onOpenChange={setIsAddVehicleOpen}>
                        <DialogTrigger asChild>
                          <Button variant="ghost" size="icon" className="h-6 w-6">
                            <Plus className="w-4 h-4" />
                          </Button>
                        </DialogTrigger>
                        <DialogContent>
                          <form onSubmit={handleAddVehicle}>
                            <DialogHeader>
                              <DialogTitle>Add Vehicle</DialogTitle>
                              <DialogDescription>Register a vehicle for {resident.firstName}.</DialogDescription>
                            </DialogHeader>
                            <div className="grid gap-4 py-4">
                              <div className="grid grid-cols-2 gap-4">
                                <div className="space-y-2">
                                  <Label>License Plate</Label>
                                  <Input name="licensePlate" required placeholder="ABC-1234" />
                                </div>
                                <div className="space-y-2">
                                  <Label>State</Label>
                                  <Input name="state" placeholder="TX" />
                                </div>
                              </div>
                              <div className="grid grid-cols-2 gap-4">
                                <div className="space-y-2">
                                  <Label>Make</Label>
                                  <Input name="make" placeholder="Toyota" />
                                </div>
                                <div className="space-y-2">
                                  <Label>Model</Label>
                                  <Input name="model" placeholder="Camry" />
                                </div>
                              </div>
                              <div className="space-y-2">
                                <Label>Color</Label>
                                <Input name="color" placeholder="Silver" />
                              </div>
                            </div>
                            <DialogFooter>
                              <Button type="submit" disabled={createVehicle.isPending}>Add Vehicle</Button>
                            </DialogFooter>
                          </form>
                        </DialogContent>
                      </Dialog>
                    </div>
                    {!vehicles || vehicles.length === 0 ? (
                      <p className="text-sm text-muted-foreground">No vehicles registered</p>
                    ) : (
                      <div className="space-y-1.5">
                        {vehicles.map(v => (
                          <div key={v.id} className="flex items-center gap-2 text-sm py-1">
                            <Car className="w-4 h-4 text-muted-foreground shrink-0" />
                            <span className="font-mono font-medium">{v.licensePlate}</span>
                            <span className="text-muted-foreground text-xs flex-1 capitalize">{v.color} {v.make} {v.model}</span>
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-6 w-6 text-destructive hover:bg-destructive/10 hover:text-destructive shrink-0"
                              onClick={async () => {
                                await deleteVehicle.mutateAsync({ id: v.id });
                                qc.invalidateQueries({ queryKey: getListResidentVehiclesQueryKey(id) });
                                toast({ title: "Vehicle removed" });
                              }}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </Button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Access policies section */}
                  <div className="px-4 py-4">
                    <div className="flex items-center justify-between mb-3">
                      <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider">Access Policies</p>
                      <Dialog open={isAssignPolicyOpen} onOpenChange={setIsAssignPolicyOpen}>
                        <DialogTrigger asChild>
                          <Button variant="ghost" size="icon" className="h-6 w-6">
                            <Plus className="w-4 h-4" />
                          </Button>
                        </DialogTrigger>
                        <DialogContent>
                          <form onSubmit={handleAssignPolicy}>
                            <DialogHeader>
                              <DialogTitle>Assign Policy</DialogTitle>
                              <DialogDescription>Grant access to a community location.</DialogDescription>
                            </DialogHeader>
                            <div className="grid gap-4 py-4">
                              <div className="space-y-2">
                                <Label>Policy</Label>
                                <Select name="policyId" required>
                                  <SelectTrigger><SelectValue placeholder="Choose policy" /></SelectTrigger>
                                  <SelectContent>
                                    {unassignedPolicies.length === 0 ? (
                                      <SelectItem value="none" disabled>All policies already assigned</SelectItem>
                                    ) : (
                                      unassignedPolicies.map(p => (
                                        <SelectItem key={p.id} value={p.id.toString()}>{p.name}</SelectItem>
                                      ))
                                    )}
                                  </SelectContent>
                                </Select>
                              </div>
                            </div>
                            <DialogFooter>
                              <Button type="submit" disabled={assignPolicy.isPending || unassignedPolicies.length === 0}>
                                Assign
                              </Button>
                            </DialogFooter>
                          </form>
                        </DialogContent>
                      </Dialog>
                    </div>
                    {!assignedPolicies || assignedPolicies.length === 0 ? (
                      <p className="text-sm text-muted-foreground">No policies assigned</p>
                    ) : (
                      <div className="space-y-1.5">
                        {assignedPolicies.map(ap => (
                          <div key={ap.policyId} className="flex items-center gap-2 text-sm py-1">
                            <Shield className="w-4 h-4 text-muted-foreground shrink-0" />
                            <span className="flex-1">{ap.policy?.name ?? `Policy #${ap.policyId}`}</span>
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-6 w-6 text-destructive hover:bg-destructive/10 hover:text-destructive shrink-0"
                              onClick={async () => {
                                await unassignPolicy.mutateAsync({ id, policyId: ap.policyId });
                                qc.invalidateQueries({ queryKey: getListResidentAccessPoliciesQueryKey(id) });
                                toast({ title: "Policy removed" });
                              }}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </Button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Full page link */}
                  <div className="px-4 py-3">
                    <Link href={`/residents/${id}`} onClick={onClose}>
                      <Button variant="outline" size="sm" className="w-full">
                        Open Full Detail Page <ChevronRight className="w-4 h-4 ml-1" />
                      </Button>
                    </Link>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}

function InfoRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 text-sm">
      <span className="text-muted-foreground shrink-0">{label}</span>
      <span className="text-right font-medium">{value}</span>
    </div>
  );
}
