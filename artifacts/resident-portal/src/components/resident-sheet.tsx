import { GateLinkButton } from "@/components/gate-link-review";
import { useState } from "react";
import {
  useGetResident, getGetResidentQueryKey,
  useUpdateResident,
  useSyncResident,
  useListResidentVehicles, getListResidentVehiclesQueryKey,
  useCreateVehicle, useDeleteVehicle, useUpdateVehicle,
  useListResidentCredentials, getListResidentCredentialsQueryKey,
  useCreateCredential, useDeleteCredential,
  useListResidentAccessPolicies, getListResidentAccessPoliciesQueryKey,
  useListAccessPolicies,
  useAssignAccessPolicy,
  useUnassignAccessPolicy,
  useListResidentSiteAccess, getListResidentSiteAccessQueryKey,
  useListResidentGroups, getListResidentGroupsQueryKey,
  useListGroups,
  useAddResidentToGroup,
  useRemoveResidentFromGroup,
  getListResidentsQueryKey,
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
import { Checkbox } from "@/components/ui/checkbox";
import { useToast } from "@/hooks/use-toast";
import {
  Binoculars, Settings, RefreshCw, Trash2, Plus, Car,
  CreditCard, Smartphone, Hash, Shield, CheckCircle2,
  XCircle, Clock, Server, ExternalLink, ChevronRight, X, Search, Users,
  Eye, EyeOff, Pencil, Printer, Home, FlaskConical,
} from "lucide-react";
import { SyncDryRunDialog } from "@/components/sync-dry-run-dialog";
import { Link } from "wouter";
import { ezTagToWiegand26Hex } from "@/lib/wiegand";

function getApiErrorMessage(error: unknown, fallback: string): string {
  if (!error || typeof error !== "object" || !("data" in error)) return fallback;
  const data = (error as { data?: unknown }).data;
  if (!data || typeof data !== "object" || !("error" in data)) return fallback;
  return typeof (data as { error?: unknown }).error === "string"
    ? (data as { error: string }).error
    : fallback;
}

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

function InfoRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <span className="text-xs text-muted-foreground shrink-0">{label}</span>
      <span className="text-xs text-right truncate">{value}</span>
    </div>
  );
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

// ─── Groups Picker ────────────────────────────────────────────────────────────
interface GroupsPickerProps {
  residentId: number;
  open: boolean;
  onClose: () => void;
}

function GroupsPicker({ residentId, open, onClose }: GroupsPickerProps) {
  const [search, setSearch] = useState("");
  const qc = useQueryClient();
  const { toast } = useToast();

  const { data: allGroups } = useListGroups();
  const { data: residentGroups } = useListResidentGroups(residentId, {
    query: { enabled: !!residentId, queryKey: getListResidentGroupsQueryKey(residentId) },
  });

  const addMutation = useAddResidentToGroup();
  const removeMutation = useRemoveResidentFromGroup();

  const assignedIds = new Set(residentGroups?.map(g => g.id) ?? []);

  const filtered = (allGroups ?? []).filter(g =>
    g.name.toLowerCase().includes(search.toLowerCase())
  );

  const toggle = async (groupId: number, currently: boolean) => {
    try {
      if (currently) {
        await removeMutation.mutateAsync({ id: residentId, groupId });
      } else {
        await addMutation.mutateAsync({ id: residentId, data: { groupId } });
      }
      qc.invalidateQueries({ queryKey: getListResidentGroupsQueryKey(residentId) });
    } catch {
      toast({ title: "Failed to update group", variant: "destructive" });
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-sm p-0 gap-0">
        <DialogHeader className="px-4 pt-4 pb-2">
          <DialogTitle>Groups</DialogTitle>
          <DialogDescription className="sr-only">Assign this resident to groups</DialogDescription>
        </DialogHeader>

        {/* Selected chips */}
        <div className="px-4 pb-2 min-h-[40px]">
          <div className="flex flex-wrap gap-1.5 border rounded-md px-3 py-2 min-h-[36px] bg-background">
            {(residentGroups ?? []).length === 0 ? (
              <span className="text-sm text-muted-foreground">No groups</span>
            ) : (
              residentGroups?.map(g => (
                <span key={g.id} className="inline-flex items-center gap-1 bg-muted text-sm px-2 py-0.5 rounded">
                  <Users className="w-3 h-3" />
                  {g.name}
                  <button
                    onClick={() => toggle(g.id, true)}
                    className="hover:text-destructive ml-0.5"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              ))
            )}
          </div>
        </div>

        {/* Search */}
        <div className="px-4 pb-2">
          <div className="relative">
            <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input
              placeholder="Search"
              className="pl-8 h-8 text-sm"
              value={search}
              onChange={e => setSearch(e.target.value)}
            />
          </div>
        </div>

        {/* Group list */}
        <div className="border-t max-h-48 overflow-y-auto">
          {filtered.map(g => {
            const assigned = assignedIds.has(g.id);
            return (
              <div
                key={g.id}
                className="flex items-center justify-between px-4 py-2.5 hover:bg-muted/50 cursor-pointer border-b last:border-0"
                onClick={() => toggle(g.id, assigned)}
              >
                <div className="flex items-center gap-2.5">
                  <Checkbox checked={assigned} onCheckedChange={() => toggle(g.id, assigned)} />
                  <Users className="w-4 h-4 text-muted-foreground" />
                  <span className="text-sm">{g.name}</span>
                </div>
                {!assigned && (
                  <button
                    onClick={(e) => { e.stopPropagation(); toggle(g.id, false); }}
                    className="text-muted-foreground hover:text-primary"
                  >
                    <Plus className="w-4 h-4" />
                  </button>
                )}
              </div>
            );
          })}
          {filtered.length === 0 && (
            <div className="px-4 py-4 text-sm text-muted-foreground text-center">No groups found</div>
          )}
        </div>

        <DialogFooter className="px-4 py-3 border-t">
          <Button variant="outline" size="sm" onClick={onClose}>Cancel</Button>
          <Button size="sm" onClick={onClose}>Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ─── Main component ───────────────────────────────────────────────────────────
export function ResidentSheet({ residentId, onClose }: ResidentSheetProps) {
  const [activeTab, setActiveTab] = useState<TabId>("overview");
  const [dryRunIds, setDryRunIds] = useState<number[] | null>(null);
  const [isAddVehicleOpen, setIsAddVehicleOpen] = useState(false);
  const [addVehicleEzTag, setAddVehicleEzTag] = useState("");
  const [editingVehicle, setEditingVehicle] = useState<any | null>(null);
  const [editVehicleEzTag, setEditVehicleEzTag] = useState("");
  const [isAddCredentialOpen, setIsAddCredentialOpen] = useState(false);
  const [credType, setCredType] = useState<"pin" | "nfc" | "mobile_app">("pin");
  const [useCustomPin, setUseCustomPin] = useState(false);
  const [revealedPins, setRevealedPins] = useState<Set<number>>(new Set());
  const togglePinReveal = (credId: number) =>
    setRevealedPins((prev) => { const next = new Set(prev); next.has(credId) ? next.delete(credId) : next.add(credId); return next; });
  const [isAssignPolicyOpen, setIsAssignPolicyOpen] = useState(false);
  const [isGroupsPickerOpen, setIsGroupsPickerOpen] = useState(false);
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
  const { data: residentGroups } = useListResidentGroups(id, {
    query: { enabled, queryKey: getListResidentGroupsQueryKey(id) },
  });

  const updateMutation = useUpdateResident();
  const syncMutation = useSyncResident();
  const createVehicle = useCreateVehicle();
  const deleteVehicle = useDeleteVehicle();
  const updateVehicle = useUpdateVehicle();
  const createCredential = useCreateCredential();
  const deleteCredential = useDeleteCredential();
  const assignPolicy = useAssignAccessPolicy();
  const unassignPolicy = useUnassignAccessPolicy();
  const removeFromGroup = useRemoveResidentFromGroup();

  const unassignedPolicies = allPolicies?.filter(p => !assignedPolicies?.some(ap => ap.policyId === p.id)) ?? [];

  const startEdit = () => {
    if (!resident) return;
    setFormData({
      firstName: resident.firstName ?? "",
      lastName: resident.lastName ?? "",
      email: resident.email ?? "",
      phone: resident.phone ?? "",
      address: resident.address ?? "",
      notes: resident.notes ?? "",
      role: resident.role ?? "resident",
      residentType: resident.residentType ?? "",
    });
    setActiveTab("edit");
  };

  const handleSave = async () => {
    if (!formData.firstName?.trim() || !formData.lastName?.trim()) {
      toast({ title: "First and last name are required", variant: "destructive" });
      return;
    }
    if (formData.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(formData.email)) {
      toast({ title: "Invalid email address", variant: "destructive" });
      return;
    }
    try {
      await updateMutation.mutateAsync({
        id,
        data: {
          ...formData,
          residentType: formData.residentType === "tenant" ? "tenant" : null,
        } as any,
      });
      qc.invalidateQueries({ queryKey: getGetResidentQueryKey(id) });
      toast({ title: "Profile saved" });
      setActiveTab("overview");
    } catch {
      toast({ title: "Failed to save", variant: "destructive" });
    }
  };

  const handleSync = async () => {
    try {
      const result = await syncMutation.mutateAsync({ id });
      qc.invalidateQueries({ queryKey: getGetResidentQueryKey(id) });
      qc.invalidateQueries({ queryKey: getListResidentSiteAccessQueryKey(id) });
      qc.invalidateQueries({ queryKey: getListResidentsQueryKey() });
      if (!result.success) {
        toast({
          title: "Sync failed",
          description: result.message,
          variant: "destructive",
        });
        return;
      }
      toast({ title: "Synced to UniFi", description: result.message });
    } catch (error) {
      qc.invalidateQueries({ queryKey: getGetResidentQueryKey(id) });
      qc.invalidateQueries({ queryKey: getListResidentSiteAccessQueryKey(id) });
      qc.invalidateQueries({ queryKey: getListResidentsQueryKey() });
      toast({
        title: "Sync failed",
        description: getApiErrorMessage(error, "The sync request could not be completed"),
        variant: "destructive",
      });
    }
  };

  const handlePrint = () => {
    if (!resident) return;
    const fullName = `${resident.firstName} ${resident.lastName}`;
    const section = (title: string, body: string) =>
      `<div class="section"><div class="section-title">${title}</div>${body}</div>`;
    const row = (label: string, value: string | null | undefined) =>
      value ? `<div class="row"><span class="label">${label}</span><span class="value">${value}</span></div>` : "";

    const vehicleRows = (vehicles ?? []).map((v, i) => {
      const parts = [v.make, v.model].filter(Boolean).join(" ");
      const details = [parts, v.color, v.state, v.rfidTag ? `EZ-Tag: ${v.rfidTag}` : null, v.tollTagNumber ? `Toll Tag: ${v.tollTagNumber}` : null].filter(Boolean).join(" · ");
      return `<div class="item"><strong>${i + 1}. ${v.licensePlate}</strong>${details ? `<div class="sub">${details}</div>` : ""}</div>`;
    }).join("") || "<p class='none'>No vehicles registered</p>";

    const credRows = (credentials ?? []).map((c, i) => {
      const typeLabel = c.type === "pin" ? "PIN" : c.type === "nfc" ? "NFC Tag" : "Mobile App";
      const val = c.type === "pin" ? (c.pinValue || "—") : c.type === "nfc" ? (c.nfcToken || "—") : "Enrolled";
      return `<div class="item"><strong>${i + 1}. ${typeLabel}</strong> — ${val}</div>`;
    }).join("") || "<p class='none'>No credentials assigned</p>";

    const policyRows = (assignedPolicies ?? []).map((ap, i) =>
      `<div class="item"><strong>${i + 1}. ${ap.policy?.name ?? `Policy #${ap.policyId}`}</strong></div>`
    ).join("") || "<p class='none'>No access policies assigned</p>";

    const html = `<!DOCTYPE html><html><head><title>${fullName} — Harpers Preserve HOA</title>
<style>
  body { font-family: Arial, sans-serif; font-size: 12px; color: #111; margin: 0; padding: 24px; }
  .header { background: #2563EB; color: #fff; padding: 16px 20px; border-radius: 6px; margin-bottom: 20px; }
  .header h1 { margin: 0 0 4px; font-size: 18px; }
  .header p { margin: 0; font-size: 11px; opacity: 0.85; }
  .name { font-size: 16px; font-weight: bold; margin-bottom: 2px; }
  .meta { color: #6B7280; font-size: 11px; margin-bottom: 16px; }
  .section { margin-bottom: 16px; }
  .section-title { background: #F3F4F6; color: #2563EB; font-weight: bold; font-size: 10px; text-transform: uppercase; letter-spacing: .05em; padding: 4px 8px; border-radius: 3px; margin-bottom: 8px; }
  .row { display: flex; justify-content: space-between; padding: 2px 0; border-bottom: 1px solid #F3F4F6; }
  .label { color: #6B7280; }
  .value { font-weight: 500; text-align: right; }
  .item { padding: 3px 0; border-bottom: 1px solid #F3F4F6; }
  .sub { color: #6B7280; font-size: 10px; margin-top: 1px; }
  .none { color: #9CA3AF; font-style: italic; }
  .footer { margin-top: 24px; border-top: 1px solid #E5E7EB; padding-top: 8px; font-size: 10px; color: #9CA3AF; text-align: center; }
  @media print { body { padding: 0; } }
</style></head><body>
<div class="header"><h1>Harpers Preserve HOA</h1><p>Resident Access Profile — Generated ${new Date().toLocaleString()}</p></div>
<div class="name">${fullName}</div>
<div class="meta">${resident.address || "—"} · ${resident.role.charAt(0).toUpperCase() + resident.role.slice(1)} · Sync: ${resident.syncStatus.replace("_", " ")}</div>
${section("Personal Details",
  row("Email", resident.email) +
  row("Phone", resident.phone) +
  row("Address", resident.address) +
  row("Added On", new Date(resident.createdAt).toLocaleDateString()) +
  (resident.notes ? row("Notes", resident.notes) : "")
)}
${section(`Vehicles (${(vehicles ?? []).length})`, vehicleRows)}
${section(`Credentials (${(credentials ?? []).length})`, credRows)}
${section(`Access Policies (${(assignedPolicies ?? []).length})`, policyRows)}
<div class="footer">Harpers Preserve HOA — Access Management System — CONFIDENTIAL</div>
</body></html>`;

    const win = window.open("", "_blank", "width=800,height=900");
    if (!win) return;
    win.document.write(html);
    win.document.close();
    win.focus();
    setTimeout(() => { win.print(); }, 400);
  };

  const handleAddVehicle = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    try {
      await createVehicle.mutateAsync({
        residentId: id,
        data: {
          licensePlate: (fd.get("licensePlate") as string).replace(/[\s-]+/g, "").toUpperCase(),
          make: fd.get("make") as string,
          model: fd.get("model") as string,
          color: fd.get("color") as string,
          state: fd.get("state") as string,
          rfidTag: fd.get("rfidTag") as string,
          tollTagNumber: (fd.get("tollTagNumber") ?? undefined) as string | undefined,
          nfcCard: (fd.get("nfcCard") ?? undefined) as string | undefined,
        },
      });
      qc.invalidateQueries({ queryKey: getListResidentVehiclesQueryKey(id) });
      setIsAddVehicleOpen(false);
      setAddVehicleEzTag("");
      toast({ title: "Vehicle added" });
    } catch (error) {
      toast({ title: getApiErrorMessage(error, "Failed to add vehicle"), variant: "destructive" });
    }
  };

  const handleAddCredential = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const type = credType;
    let pinValue: string | undefined;
    if (type === "pin") {
      if (useCustomPin) {
        const custom = (fd.get("customPin") as string ?? "").trim();
        if (!/^\d{4,8}$/.test(custom)) {
          toast({ title: "PIN must be 4–8 digits", variant: "destructive" });
          return;
        }
        pinValue = custom;
      }
      // Otherwise the server picks a PIN no other resident uses.
    }
    const nfcToken = type === "nfc" ? (fd.get("nfcToken") as string).trim() : undefined;
    if (type === "nfc" && (!nfcToken || !/^[0-9a-fA-F:]+$/.test(nfcToken))) {
      toast({ title: "NFC token must be hex characters (e.g. 04:AB:CD:12:EF)", variant: "destructive" });
      return;
    }
    try {
      await createCredential.mutateAsync({
        residentId: id,
        data: {
          type,
          pinValue,
          nfcToken,
        },
      });
      qc.invalidateQueries({ queryKey: getListResidentCredentialsQueryKey(id) });
      setIsAddCredentialOpen(false);
      toast({ title: "Credential added" });
    } catch (error) {
      toast({ title: getApiErrorMessage(error, "Failed to add credential"), variant: "destructive" });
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
    <>
      <Sheet open={!!residentId} onOpenChange={(open) => { if (!open) onClose(); }}>
        <SheetContent
          side="right"
          className="w-full sm:w-[420px] p-0 flex flex-col overflow-hidden"
          onOpenAutoFocus={(e) => e.preventDefault()}
        >
          {/* ── Header ── */}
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

          {/* ── Body ── */}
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
                    {/* Avatar + name */}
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
                            {resident.syncStatus === "synced" ? "Active" : resident.syncStatus.replace("_", " ")}
                          </Badge>
                          {resident.residentType === "tenant" && (
                            <Badge className="text-xs border bg-amber-100 text-amber-700 border-amber-200 hover:bg-amber-100">
                              Tenant
                            </Badge>
                          )}
                          {resident.hasPendingChanges && (
                            <Badge variant="outline" className="text-xs border-none bg-amber-100 text-amber-800">
                              changes pending
                            </Badge>
                          )}
                        </div>
                      </div>
                      {resident.residentType !== "tenant" && (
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
                      )}
                    </div>

                    {/* Info rows */}
                    <div className="px-4 py-3 space-y-2.5">
                      <InfoRow label="Email" value={resident.email || "—"} />
                      <InfoRow label="Phone" value={resident.phone || "—"} />
                      {resident.address && <InfoRow label="Address" value={resident.address} />}
                    </div>

                    {/* Secondary Contact */}
                    {(resident.secFirstName || resident.secEmail) && (
                      <div className="px-4 pb-3">
                        <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider mb-2">Secondary Contact</p>
                        <div className="space-y-2 rounded-md border bg-muted/30 px-3 py-2.5">
                          {(resident.secFirstName || resident.secLastName) && (
                            <InfoRow label="Name" value={[resident.secFirstName, resident.secLastName].filter(Boolean).join(" ")} />
                          )}
                          {resident.secEmail && <InfoRow label="Email" value={resident.secEmail} />}
                          {resident.secPhone && <InfoRow label="Phone" value={resident.secPhone} />}
                          {resident.secAddress && <InfoRow label="Address" value={resident.secAddress} />}
                        </div>
                      </div>
                    )}

                    {/* Groups */}
                    <div className="px-4 py-3">
                      <div className="flex items-center justify-between mb-2">
                        <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider">Groups</p>
                        <button
                          onClick={() => setIsGroupsPickerOpen(true)}
                          className="text-xs text-primary hover:underline"
                        >
                          Edit
                        </button>
                      </div>
                      {!residentGroups || residentGroups.length === 0 ? (
                        <p className="text-sm text-muted-foreground">No groups assigned</p>
                      ) : (
                        <div className="flex flex-wrap gap-1.5">
                          {residentGroups.map(g => (
                            <span key={g.id} className="inline-flex items-center gap-1.5 bg-muted text-sm px-2.5 py-1 rounded-md">
                              <Users className="w-3.5 h-3.5 text-muted-foreground" />
                              {g.name}
                            </span>
                          ))}
                        </div>
                      )}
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
                              {c.type === "pin" && (
                                <span className="ml-auto flex items-center gap-1">
                                  <span className="font-mono text-muted-foreground text-xs">
                                    {revealedPins.has(c.id) ? (c.pinValue ?? "—") : "••••••"}
                                  </span>
                                  <button onClick={() => togglePinReveal(c.id)} className="text-muted-foreground hover:text-foreground transition-colors" title={revealedPins.has(c.id) ? "Hide PIN" : "Show PIN"}>
                                    {revealedPins.has(c.id) ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                                  </button>
                                </span>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* Policies summary */}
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

                    {/* Vehicles */}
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

                    <div className="px-4 py-3 space-y-2">
                      {resident.residentType === "tenant" ? (
                        <div className="flex items-center gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-700">
                          <Home className="h-3.5 w-3.5 shrink-0" />
                          <span>Tenant — UniFi sync is disabled for renters.</span>
                        </div>
                      ) : (
                        <Button
                          size="sm"
                          className="w-full gap-2"
                          onClick={handleSync}
                          disabled={syncMutation.isPending}
                        >
                          <RefreshCw className={`w-4 h-4 ${syncMutation.isPending ? "animate-spin" : ""}`} />
                          {syncMutation.isPending ? "Syncing…" : "Sync to UniFi"}
                        </Button>
                      )}
                      {resident.residentType !== "tenant" && (
                        <Button variant="outline" size="sm" className="w-full gap-2" onClick={() => setDryRunIds([resident.id])} data-testid="btn-sync-dry-run">
                          <FlaskConical className="w-4 h-4" /> Dry run (no changes)
                        </Button>
                      )}
                      <Button variant="outline" size="sm" className="w-full gap-2" onClick={handlePrint}>
                        <Printer className="w-4 h-4" /> Print Resident Info
                      </Button>
                      <Button variant="outline" size="sm" className="w-full gap-2" onClick={startEdit}>
                        <Settings className="w-4 h-4" /> Edit Profile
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
                              {entry.syncStatus === "error" && <GateLinkButton id={id} siteId={entry.siteId} siteName={entry.site.name} message={entry.syncError} />}
                            </div>
                          </div>
                        );
                      })
                    )}
                    <div className="px-4 py-3">
                      {resident.residentType === "tenant" ? (
                        <div className="flex items-center gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-700">
                          <Home className="h-3.5 w-3.5 shrink-0" />
                          <span>Tenant — sync to UniFi is disabled.</span>
                        </div>
                      ) : (
                        <Button variant="outline" size="sm" className="w-full" onClick={handleSync} disabled={syncMutation.isPending}>
                          <RefreshCw className={`w-4 h-4 mr-2 ${syncMutation.isPending ? "animate-spin" : ""}`} />
                          Sync to All Sites
                        </Button>
                      )}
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
                            onChange={e => setFormData(f => ({ ...f, firstName: e.target.value.charAt(0).toUpperCase() + e.target.value.slice(1) }))}
                            className="h-8 text-sm"
                          />
                        </div>
                        <div className="space-y-1">
                          <Label className="text-xs">Last Name</Label>
                          <Input
                            value={formData.lastName ?? resident.lastName}
                            onChange={e => setFormData(f => ({ ...f, lastName: e.target.value.charAt(0).toUpperCase() + e.target.value.slice(1) }))}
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
                      <div className="space-y-1">
                        <Label className="text-xs">Phone</Label>
                        <Input
                          value={formData.phone ?? resident.phone ?? ""}
                          onChange={e => setFormData(f => ({ ...f, phone: e.target.value }))}
                          className="h-8 text-sm"
                        />
                      </div>
                      <div className="space-y-1">
                        <Label className="text-xs">Address</Label>
                        <Input
                          value={formData.address ?? resident.address ?? ""}
                          onChange={e => setFormData(f => ({ ...f, address: e.target.value.replace(/(?:^|\s)\S/g, c => c.toUpperCase()) }))}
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
                      <div className="flex items-center gap-3 rounded-md border px-3 py-2.5 bg-muted/40">
                        <Checkbox
                          id="isTenant"
                          checked={formData.residentType === "tenant"}
                          onCheckedChange={(checked) =>
                            setFormData(f => ({ ...f, residentType: checked ? "tenant" : "" }))
                          }
                        />
                        <div className="flex-1">
                          <Label htmlFor="isTenant" className="text-xs font-medium cursor-pointer flex items-center gap-1.5">
                            <Home className="h-3.5 w-3.5 text-amber-600" />
                            Mark as Tenant (Renter)
                          </Label>
                          <p className="text-xs text-muted-foreground mt-0.5">
                            Tenants will not sync to UniFi Access hardware.
                          </p>
                        </div>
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

                    {/* Groups section */}
                    <div className="px-4 py-4">
                      <div className="flex items-center justify-between mb-3">
                        <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider">Groups</p>
                        <button
                          onClick={() => setIsGroupsPickerOpen(true)}
                          className="text-xs text-primary hover:underline"
                        >
                          Edit
                        </button>
                      </div>
                      <div className="border rounded-md px-3 py-2 min-h-[36px] flex flex-wrap gap-1.5">
                        {!residentGroups || residentGroups.length === 0 ? (
                          <span className="text-sm text-muted-foreground">No groups assigned</span>
                        ) : (
                          residentGroups.map(g => (
                            <span key={g.id} className="inline-flex items-center gap-1 bg-muted text-sm px-2 py-0.5 rounded">
                              <Users className="w-3 h-3" />
                              {g.name}
                              <button
                                onClick={async () => {
                                  await removeFromGroup.mutateAsync({ id, groupId: g.id });
                                  qc.invalidateQueries({ queryKey: getListResidentGroupsQueryKey(id) });
                                }}
                                className="hover:text-destructive ml-0.5"
                              >
                                <X className="w-3 h-3" />
                              </button>
                            </span>
                          ))
                        )}
                      </div>
                    </div>

                    {/* Credentials section */}
                    <div className="px-4 py-4">
                      <div className="flex items-center justify-between mb-3">
                        <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider">Credentials</p>
                        <Dialog open={isAddCredentialOpen} onOpenChange={(o) => { setIsAddCredentialOpen(o); if (!o) { setCredType("pin"); setUseCustomPin(false); } }}>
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
                                  <Select value={credType} onValueChange={(v) => setCredType(v as typeof credType)}>
                                    <SelectTrigger><SelectValue /></SelectTrigger>
                                    <SelectContent>
                                      <SelectItem value="pin">PIN Code</SelectItem>
                                      <SelectItem value="nfc">NFC Card / Fob</SelectItem>
                                      <SelectItem value="mobile_app">Mobile App</SelectItem>
                                    </SelectContent>
                                  </Select>
                                </div>
                                {credType === "pin" && (
                                  <div className="space-y-3">
                                    <div className="flex items-center gap-2">
                                      <input
                                        type="checkbox"
                                        id="customPinToggleSheet"
                                        checked={useCustomPin}
                                        onChange={(e) => setUseCustomPin(e.target.checked)}
                                        className="h-4 w-4 rounded border-input accent-primary"
                                      />
                                      <label htmlFor="customPinToggleSheet" className="text-sm cursor-pointer select-none">Enter a custom PIN</label>
                                    </div>
                                    {useCustomPin ? (
                                      <div className="space-y-1">
                                        <Input
                                          name="customPin"
                                          type="text"
                                          inputMode="numeric"
                                          pattern="\d{4,8}"
                                          maxLength={8}
                                          placeholder="e.g. 123456"
                                          autoComplete="off"
                                          required
                                        />
                                        <p className="text-xs text-muted-foreground">4–8 digit numeric PIN</p>
                                      </div>
                                    ) : (
                                      <p className="text-sm text-muted-foreground bg-muted rounded-md px-3 py-2">
                                        A 6-digit PIN will be automatically generated and synced to UniFi.
                                      </p>
                                    )}
                                  </div>
                                )}
                                {credType === "nfc" && (
                                  <div className="space-y-2">
                                    <Label>NFC Token</Label>
                                    <Input name="nfcToken" placeholder="04:AB:CD:12:EF:34" />
                                    <p className="text-xs text-muted-foreground">Hex characters from the card/fob (e.g. 04:AB:CD:12:EF:34)</p>
                                  </div>
                                )}
                                {credType === "mobile_app" && (
                                  <p className="text-sm text-muted-foreground bg-muted rounded-md px-3 py-2">
                                    Tracked for reference. The resident must accept the UniFi Access app invite to activate mobile access.
                                  </p>
                                )}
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
                              {c.type === "pin" && (
                                <span className="flex items-center gap-1">
                                  <span className="font-mono text-muted-foreground text-xs">
                                    {revealedPins.has(c.id) ? (c.pinValue ?? "—") : "••••••"}
                                  </span>
                                  <button onClick={() => togglePinReveal(c.id)} className="text-muted-foreground hover:text-foreground transition-colors" title={revealedPins.has(c.id) ? "Hide PIN" : "Show PIN"}>
                                    {revealedPins.has(c.id) ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                                  </button>
                                </span>
                              )}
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
                                    <Input name="licensePlate" required placeholder="ABC1234" className="uppercase" onChange={(e) => { e.target.value = e.target.value.replace(/[\s-]+/g, "").toUpperCase(); }} />
                                  </div>
                                  <div className="space-y-2">
                                    <Label>State</Label>
                                    <Input name="state" placeholder="TX" />
                                  </div>
                                </div>
                                <div className="grid grid-cols-2 gap-4">
                                  <div className="space-y-2">
                                    <Label>Make</Label>
                                    <Input name="make" placeholder="Toyota" onChange={e => { e.target.value = e.target.value.toUpperCase(); }} />
                                  </div>
                                  <div className="space-y-2">
                                    <Label>Model</Label>
                                    <Input name="model" placeholder="Camry" onChange={e => { e.target.value = e.target.value.toUpperCase(); }} />
                                  </div>
                                </div>
                                <div className="grid grid-cols-2 gap-4">
                                  <div className="space-y-2">
                                    <Label>Color</Label>
                                    <Input name="color" placeholder="Silver" />
                                  </div>
                                  <div className="space-y-2">
                                    <Label>EZ-Tag #</Label>
                                    <Input
                                      name="rfidTag"
                                      placeholder="e.g. HCTR11342201"
                                      value={addVehicleEzTag}
                                      onChange={(e) => setAddVehicleEzTag(e.target.value.toUpperCase())}
                                    />
                                    {(() => {
                                      const hex = ezTagToWiegand26Hex(addVehicleEzTag);
                                      return hex ? (
                                        <p className="text-xs text-muted-foreground font-mono">
                                          Wiegand&nbsp;26-bit: <span className="text-foreground font-semibold">{hex}</span>
                                        </p>
                                      ) : null;
                                    })()}
                                  </div>
                                </div>
                                <div className="grid grid-cols-2 gap-4">
                                  <div className="space-y-2">
                                    <Label>Toll Tag #</Label>
                                    <Input name="tollTagNumber" placeholder="Toll Tag number" onChange={e => { e.target.value = e.target.value.toUpperCase(); }} />
                                  </div>
                                  <div className="space-y-2">
                                    <Label>NFC Card #</Label>
                                    <Input name="nfcCard" placeholder="e.g. 0123456789" />
                                  </div>
                                </div>
                              </div>
                              <DialogFooter>
                                <Button type="submit" disabled={createVehicle.isPending}>Add Vehicle</Button>
                              </DialogFooter>
                            </form>
                          </DialogContent>
                        </Dialog>

                        {/* Edit Vehicle Dialog */}
                        <Dialog open={!!editingVehicle} onOpenChange={(open) => { if (!open) { setEditingVehicle(null); setEditVehicleEzTag(""); } }}>
                          <DialogContent>
                            <form onSubmit={async (e) => {
                              e.preventDefault();
                              if (!editingVehicle) return;
                              const fd = new FormData(e.currentTarget);
                              try {
                                await updateVehicle.mutateAsync({
                                  id: editingVehicle.id,
                                  data: {
                                    licensePlate: (fd.get("licensePlate") as string).replace(/[\s-]+/g, "").toUpperCase(),
                                    make: fd.get("make") as string,
                                    model: fd.get("model") as string,
                                    color: fd.get("color") as string,
                                    state: fd.get("state") as string,
                                    rfidTag: fd.get("rfidTag") as string,
                                    tollTagNumber: (fd.get("tollTagNumber") ?? undefined) as string | undefined,
                                    nfcCard: (fd.get("nfcCard") ?? undefined) as string | undefined,
                                  },
                                });
                                qc.invalidateQueries({ queryKey: getListResidentVehiclesQueryKey(id) });
                                setEditingVehicle(null);
                                setEditVehicleEzTag("");
                                toast({ title: "Vehicle updated" });
                              } catch (error) {
                                toast({ title: getApiErrorMessage(error, "Failed to update vehicle"), variant: "destructive" });
                              }
                            }}>
                              <DialogHeader>
                                <DialogTitle>Edit Vehicle</DialogTitle>
                                <DialogDescription>Update details for this vehicle.</DialogDescription>
                              </DialogHeader>
                              <div className="grid gap-4 py-4">
                                <div className="grid grid-cols-2 gap-4">
                                  <div className="space-y-2">
                                    <Label>License Plate</Label>
                                    <Input name="licensePlate" required defaultValue={editingVehicle?.licensePlate ?? ""} className="uppercase" onChange={(e) => { e.target.value = e.target.value.replace(/[\s-]+/g, "").toUpperCase(); }} />
                                  </div>
                                  <div className="space-y-2">
                                    <Label>State</Label>
                                    <Input name="state" defaultValue={editingVehicle?.state ?? ""} placeholder="TX" />
                                  </div>
                                </div>
                                <div className="grid grid-cols-2 gap-4">
                                  <div className="space-y-2">
                                    <Label>Make</Label>
                                    <Input name="make" defaultValue={editingVehicle?.make ?? ""} placeholder="Toyota" onChange={e => { e.target.value = e.target.value.toUpperCase(); }} />
                                  </div>
                                  <div className="space-y-2">
                                    <Label>Model</Label>
                                    <Input name="model" defaultValue={editingVehicle?.model ?? ""} placeholder="Camry" onChange={e => { e.target.value = e.target.value.toUpperCase(); }} />
                                  </div>
                                </div>
                                <div className="grid grid-cols-2 gap-4">
                                  <div className="space-y-2">
                                    <Label>Color</Label>
                                    <Input name="color" defaultValue={editingVehicle?.color ?? ""} placeholder="Silver" />
                                  </div>
                                  <div className="space-y-2">
                                    <Label>EZ-Tag #</Label>
                                    <Input
                                      name="rfidTag"
                                      placeholder="e.g. HCTR11342201"
                                      value={editVehicleEzTag}
                                      onChange={(e) => setEditVehicleEzTag(e.target.value.toUpperCase())}
                                    />
                                    {(() => {
                                      const hex = ezTagToWiegand26Hex(editVehicleEzTag);
                                      return hex ? (
                                        <p className="text-xs text-muted-foreground font-mono">
                                          Wiegand&nbsp;26-bit: <span className="text-foreground font-semibold">{hex}</span>
                                        </p>
                                      ) : null;
                                    })()}
                                  </div>
                                </div>
                                <div className="grid grid-cols-2 gap-4">
                                  <div className="space-y-2">
                                    <Label>Toll Tag #</Label>
                                    <Input name="tollTagNumber" defaultValue={editingVehicle?.tollTagNumber ?? ""} placeholder="Toll Tag number" onChange={e => { e.target.value = e.target.value.toUpperCase(); }} />
                                  </div>
                                  <div className="space-y-2">
                                    <Label>NFC Card #</Label>
                                    <Input name="nfcCard" defaultValue={editingVehicle?.nfcCard ?? ""} placeholder="e.g. 0123456789" />
                                  </div>
                                </div>
                              </div>
                              <DialogFooter>
                                <Button type="submit" disabled={updateVehicle.isPending}>Save Changes</Button>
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
                            <div key={v.id} className="flex items-start gap-2 text-sm py-1">
                              <Car className="w-4 h-4 text-muted-foreground shrink-0 mt-0.5" />
                              <div className="flex-1 min-w-0">
                                <div className="flex items-center gap-2">
                                  <span className="font-mono font-medium">{v.licensePlate}</span>
                                  <span className="text-muted-foreground text-xs capitalize">{v.color} {v.make} {v.model}</span>
                                </div>
                                {v.rfidTag && (() => {
                                  const hex = ezTagToWiegand26Hex(v.rfidTag);
                                  return hex ? (
                                    <p className="text-xs text-muted-foreground font-mono mt-0.5">
                                      EZ-Tag {v.rfidTag} · Wiegand: <span className="text-foreground font-semibold">{hex}</span>
                                    </p>
                                  ) : (
                                    <p className="text-xs text-muted-foreground mt-0.5">EZ-Tag: {v.rfidTag}</p>
                                  );
                                })()}
                              </div>
                              <div className="flex items-center gap-0.5 shrink-0">
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  className="h-6 w-6"
                                  onClick={() => { setEditingVehicle(v); setEditVehicleEzTag(v.rfidTag ?? ""); }}
                                >
                                  <Pencil className="w-3.5 h-3.5" />
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  className="h-6 w-6 text-destructive hover:bg-destructive/10 hover:text-destructive"
                                  onClick={async () => {
                                    await deleteVehicle.mutateAsync({ id: v.id });
                                    qc.invalidateQueries({ queryKey: getListResidentVehiclesQueryKey(id) });
                                    toast({ title: "Vehicle removed" });
                                  }}
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </Button>
                              </div>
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
      <SyncDryRunDialog residentIds={dryRunIds ?? []} open={dryRunIds !== null} onOpenChange={(o) => { if (!o) setDryRunIds(null); }} />
      </Sheet>

      {/* Groups picker dialog — outside Sheet so it renders on top */}
      {residentId && (
        <GroupsPicker
          residentId={residentId}
          open={isGroupsPickerOpen}
          onClose={() => setIsGroupsPickerOpen(false)}
        />
      )}
    </>
  );
}
