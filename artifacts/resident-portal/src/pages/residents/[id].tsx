import { GateLinkButton } from "@/components/gate-link-review";
import { useState, useRef } from "react";
import { useParams, useLocation, useSearch } from "wouter";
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
  useListResidentSiteAccess, getListResidentSiteAccessQueryKey,
  getListResidentsQueryKey,
  getGetDashboardStatsQueryKey,
  useListTenantRegistrations, getListTenantRegistrationsQueryKey,
  useUploadTenantLeaseDocument,
  useApproveTenantRegistration,
  useRejectTenantRegistration,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { Layout } from "@/components/layout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useToast } from "@/hooks/use-toast";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ChevronLeft, Car, Key, Shield, RefreshCw, Trash2, Save, Plus, Server, CheckCircle2, XCircle, Clock, AlertTriangle, Eye, EyeOff, Pencil, Printer, FileText, Upload, Download, FlaskConical } from "lucide-react";
import { SyncDryRunDialog } from "@/components/sync-dry-run-dialog";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Label } from "@/components/ui/label";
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

import { useAuth } from "@/contexts/auth-context";

export default function ResidentDetail() {
  const { user } = useAuth();
  const { id: idStr } = useParams();
  const id = parseInt(idStr || "0", 10);
  const [, setLocation] = useLocation();
  const search = useSearch();
  const searchParams = new URLSearchParams(search);
  // Return to the same queue page/filters the resident was opened from.
  const pendingQueueHref = `/pending-registrations${searchParams.get("list") ? `?${searchParams.get("list")}` : ""}`;
  const backHref = searchParams.get("from") === "pending-registrations"
    ? pendingQueueHref
    : "/residents";
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const { data: resident, isLoading: isResidentLoading } = useGetResident(id, { 
    query: { enabled: !!id, queryKey: getGetResidentQueryKey(id), refetchInterval: 15_000, refetchOnMount: "always" } 
  });

  const { data: vehicles, isLoading: isVehiclesLoading } = useListResidentVehicles(id, {
    query: { enabled: !!id, queryKey: getListResidentVehiclesQueryKey(id) }
  });

  const { data: credentials, isLoading: isCredentialsLoading } = useListResidentCredentials(id, {
    query: { enabled: !!id, queryKey: getListResidentCredentialsQueryKey(id) }
  });

  const { data: assignedPolicies, isLoading: isPoliciesLoading } = useListResidentAccessPolicies(id, {
    query: { enabled: !!id, queryKey: getListResidentAccessPoliciesQueryKey(id) }
  });

  const { data: allPolicies } = useListAccessPolicies();

  const { data: siteAccess, isLoading: isSiteAccessLoading } = useListResidentSiteAccess(id, {
    query: { enabled: !!id, queryKey: getListResidentSiteAccessQueryKey(id) }
  });

  const updateMutation = useUpdateResident();
  const syncMutation = useSyncResident();
  const createVehicle = useCreateVehicle();
  const deleteVehicle = useDeleteVehicle();
  const updateVehicle = useUpdateVehicle();
  const createCredential = useCreateCredential();
  const deleteCredential = useDeleteCredential();
  const assignPolicy = useAssignAccessPolicy();
  const uploadLease = useUploadTenantLeaseDocument();
  const approveTenant = useApproveTenantRegistration();
  const rejectTenant = useRejectTenantRegistration();

  const { data: tenantRegs, refetch: refetchTenantRegs } = useListTenantRegistrations(
    { residentId: id },
    { query: { enabled: !!id && user?.isAdmin === true, queryKey: getListTenantRegistrationsQueryKey({ residentId: id }) } }
  );
  const tenantReg = user?.isAdmin ? tenantRegs?.[0] : undefined;

  const [isEditing, setIsEditing] = useState(false);
  const [dryRunIds, setDryRunIds] = useState<number[] | null>(null);
  const [formData, setFormData] = useState<any>({});
  const [showSyncConfirm, setShowSyncConfirm] = useState(false);
  const [rejectReason, setRejectReason] = useState("");
  const [showRejectDialog, setShowRejectDialog] = useState(false);
  const leaseFileRef = useRef<HTMLInputElement>(null);
  
  // Dialog states
  const [isAddVehicleOpen, setIsAddVehicleOpen] = useState(false);
  const [addVehicleEzTag, setAddVehicleEzTag] = useState("");
  const [editingVehicle, setEditingVehicle] = useState<any | null>(null);
  const [editVehicleEzTag, setEditVehicleEzTag] = useState("");
  const [isAddCredentialOpen, setIsAddCredentialOpen] = useState(false);
  const [credType, setCredType] = useState<"pin" | "nfc" | "mobile_app">("pin");
  const [useCustomPin, setUseCustomPin] = useState(false);
  const [isAssignPolicyOpen, setIsAssignPolicyOpen] = useState(false);
  const [revealedPins, setRevealedPins] = useState<Set<number>>(new Set());
  const togglePinReveal = (credId: number) =>
    setRevealedPins((prev) => { const next = new Set(prev); next.has(credId) ? next.delete(credId) : next.add(credId); return next; });

  const startEditing = () => {
    if (resident) {
      setFormData({
        firstName: resident.firstName,
        lastName: resident.lastName,
        email: resident.email,
        phone: resident.phone,
        role: resident.role,
        address: resident.address,
        notes: resident.notes || "",
        secFirstName: resident.secFirstName || "",
        secLastName: resident.secLastName || "",
        secAddress: resident.secAddress || "",
        secEmail: resident.secEmail || "",
        secPhone: resident.secPhone || "",
        householdExceptionReason: "",
      });
      setIsEditing(true);
    }
  };

  const handleUpdate = async () => {
    try {
      await updateMutation.mutateAsync({ id, data: formData });
      queryClient.invalidateQueries({ queryKey: getGetResidentQueryKey(id) });
      queryClient.invalidateQueries({ queryKey: getListResidentsQueryKey() });
      queryClient.invalidateQueries({ queryKey: getGetDashboardStatsQueryKey() });
      setIsEditing(false);
      toast({ title: "Profile updated successfully" });
    } catch (e) {
      toast({ title: "Failed to update profile", variant: "destructive" });
    }
  };

  const handleSync = async () => {
    try {
      const result = await syncMutation.mutateAsync({ id });
      queryClient.invalidateQueries({ queryKey: getGetResidentQueryKey(id) });
      queryClient.invalidateQueries({ queryKey: getListResidentSiteAccessQueryKey(id) });
      queryClient.invalidateQueries({ queryKey: getListResidentsQueryKey() });
      queryClient.invalidateQueries({ queryKey: getGetDashboardStatsQueryKey() });
      if (!result.success) {
        toast({
          title: "Failed to sync resident",
          description: result.message,
          variant: "destructive",
        });
        return;
      }
      toast({
        title: "Resident synced to UniFi",
        description: result.message,
      });
    } catch (e) {
      queryClient.invalidateQueries({ queryKey: getGetResidentQueryKey(id) });
      queryClient.invalidateQueries({ queryKey: getListResidentSiteAccessQueryKey(id) });
      queryClient.invalidateQueries({ queryKey: getListResidentsQueryKey() });
      toast({
        title: "Failed to sync resident",
        description: getApiErrorMessage(e, "The sync request could not be completed"),
        variant: "destructive",
      });
    }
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
        }
      });
      queryClient.invalidateQueries({ queryKey: getListResidentVehiclesQueryKey(id) });
      queryClient.invalidateQueries({ queryKey: getGetResidentQueryKey(id) });
      queryClient.invalidateQueries({ queryKey: getListResidentsQueryKey() });
      setIsAddVehicleOpen(false);
      setAddVehicleEzTag("");
      toast({ title: "Vehicle added" });
    } catch (err) {
      toast({ title: getApiErrorMessage(err, "Failed to add vehicle"), variant: "destructive" });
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
    const nfcToken = type === "nfc" ? (fd.get("nfcToken") as string ?? "").trim() : undefined;
    if (type === "nfc" && (!nfcToken || !/^[0-9a-fA-F:]+$/.test(nfcToken))) {
      toast({ title: "NFC token must be hex characters (e.g. 04:AB:CD:12:EF:34)", variant: "destructive" });
      return;
    }
    try {
      await createCredential.mutateAsync({
        residentId: id,
        data: {
          type,
          pinValue,
          nfcToken,
        }
      });
      queryClient.invalidateQueries({ queryKey: getListResidentCredentialsQueryKey(id) });
      queryClient.invalidateQueries({ queryKey: getGetResidentQueryKey(id) });
      queryClient.invalidateQueries({ queryKey: getListResidentsQueryKey() });
      setIsAddCredentialOpen(false);
      toast({ title: "Credential added" });
    } catch (err) {
      toast({ title: getApiErrorMessage(err, "Failed to add credential"), variant: "destructive" });
    }
  };

  const handleDeleteVehicle = async (vehicleId: number) => {
    try {
      await deleteVehicle.mutateAsync({ id: vehicleId });
      queryClient.invalidateQueries({ queryKey: getListResidentVehiclesQueryKey(id) });
      queryClient.invalidateQueries({ queryKey: getGetResidentQueryKey(id) });
      queryClient.invalidateQueries({ queryKey: getListResidentsQueryKey() });
      toast({ title: "Vehicle removed" });
    } catch (err) {
      toast({ title: "Failed to remove vehicle", variant: "destructive" });
    }
  };

  const handleUpdateVehicle = async (e: React.FormEvent<HTMLFormElement>) => {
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
      queryClient.invalidateQueries({ queryKey: getListResidentVehiclesQueryKey(id) });
      queryClient.invalidateQueries({ queryKey: getGetResidentQueryKey(id) });
      queryClient.invalidateQueries({ queryKey: getListResidentsQueryKey() });
      setEditingVehicle(null);
      setEditVehicleEzTag("");
      toast({ title: "Vehicle updated" });
    } catch (err) {
      toast({ title: getApiErrorMessage(err, "Failed to update vehicle"), variant: "destructive" });
    }
  };

  const handleDeleteCredential = async (credId: number) => {
    try {
      await deleteCredential.mutateAsync({ id: credId });
      queryClient.invalidateQueries({ queryKey: getListResidentCredentialsQueryKey(id) });
      queryClient.invalidateQueries({ queryKey: getGetResidentQueryKey(id) });
      queryClient.invalidateQueries({ queryKey: getListResidentsQueryKey() });
      toast({ title: "Credential removed" });
    } catch (err) {
      toast({ title: "Failed to remove credential", variant: "destructive" });
    }
  };

  const handleAssignPolicy = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const policyId = parseInt(fd.get("policyId") as string, 10);
    if (!policyId) return;
    try {
      await assignPolicy.mutateAsync({ id, data: { policyId } });
      queryClient.invalidateQueries({ queryKey: getListResidentAccessPoliciesQueryKey(id) });
      setIsAssignPolicyOpen(false);
      toast({ title: "Policy assigned" });
    } catch (err) {
      toast({ title: "Failed to assign policy", variant: "destructive" });
    }
  };

  if (isResidentLoading) {
    return (
      <Layout>
        <div className="space-y-6">
          <Skeleton className="h-10 w-1/3" />
          <Skeleton className="h-64 w-full" />
        </div>
      </Layout>
    );
  }

  if (!resident) {
    return (
      <Layout>
        <div className="text-center py-12">
          <h2 className="text-2xl font-bold">Resident not found</h2>
          <Button className="mt-4" onClick={() => setLocation("/residents")}>Back to Residents</Button>
        </div>
      </Layout>
    );
  }

  const getStatusColor = (status: string) => {
    switch (status) {
      case "synced": return "bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-300";
      case "pending": return "bg-yellow-100 text-yellow-800 dark:bg-yellow-900/30 dark:text-yellow-300";
      case "error": return "bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-300";
      default: return "bg-gray-100 text-gray-800 dark:bg-gray-800 dark:text-gray-300";
    }
  };

  const unassignedPolicies = allPolicies?.filter(p => !assignedPolicies?.some(ap => ap.policyId === p.id)) || [];

  return (
    <Layout>
      <div className="space-y-6 max-w-5xl mx-auto">
        <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
          <div className="flex items-center gap-4">
            <Link href={backHref}>
              <Button variant="ghost" size="icon" data-testid="btn-back">
                <ChevronLeft className="h-4 w-4" />
              </Button>
            </Link>
            <div>
              <h1 className="text-3xl font-bold tracking-tight">{resident.firstName} {resident.lastName}</h1>
              <div className="flex items-center gap-2 mt-1">
                <Badge variant="secondary" className="capitalize">{resident.role}</Badge>
                <span className="text-sm text-muted-foreground">{resident.address}</span>
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Badge variant="outline" className={`capitalize ${getStatusColor(resident.syncStatus)} border-none py-1.5 px-3`} data-testid="badge-sync-status">
              {resident.syncStatus.replace('_', ' ')}
            </Badge>
            <Button variant="outline" onClick={() => {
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
              const policyRowsHtml = (assignedPolicies ?? []).map((ap, i) =>
                `<div class="item"><strong>${i + 1}. ${ap.policy?.name ?? `Policy #${ap.policyId}`}</strong></div>`
              ).join("") || "<p class='none'>No access policies assigned</p>";
              const html = `<!DOCTYPE html><html><head><title>${fullName} — Harpers Preserve HOA</title>
<style>
  body{font-family:Arial,sans-serif;font-size:12px;color:#111;margin:0;padding:24px}
  .header{background:#2563EB;color:#fff;padding:16px 20px;border-radius:6px;margin-bottom:20px}
  .header h1{margin:0 0 4px;font-size:18px}.header p{margin:0;font-size:11px;opacity:.85}
  .name{font-size:16px;font-weight:bold;margin-bottom:2px}
  .meta{color:#6B7280;font-size:11px;margin-bottom:16px}
  .section{margin-bottom:16px}
  .section-title{background:#F3F4F6;color:#2563EB;font-weight:bold;font-size:10px;text-transform:uppercase;letter-spacing:.05em;padding:4px 8px;border-radius:3px;margin-bottom:8px}
  .row{display:flex;justify-content:space-between;padding:2px 0;border-bottom:1px solid #F3F4F6}
  .label{color:#6B7280}.value{font-weight:500;text-align:right}
  .item{padding:3px 0;border-bottom:1px solid #F3F4F6}
  .sub{color:#6B7280;font-size:10px;margin-top:1px}
  .none{color:#9CA3AF;font-style:italic}
  .footer{margin-top:24px;border-top:1px solid #E5E7EB;padding-top:8px;font-size:10px;color:#9CA3AF;text-align:center}
  @media print{body{padding:0}}
</style></head><body>
<div class="header"><h1>Harpers Preserve HOA</h1><p>Resident Access Profile — Generated ${new Date().toLocaleString()}</p></div>
<div class="name">${fullName}</div>
<div class="meta">${resident.address || "—"} · ${resident.role.charAt(0).toUpperCase() + resident.role.slice(1)} · Sync: ${resident.syncStatus.replace("_", " ")}</div>
${section("Personal Details", row("Email", resident.email) + row("Phone", resident.phone) + row("Address", resident.address) + row("Added On", new Date(resident.createdAt).toLocaleDateString()) + (resident.notes ? row("Notes", resident.notes) : ""))}
${section(`Vehicles (${(vehicles ?? []).length})`, vehicleRows)}
${section(`Credentials (${(credentials ?? []).length})`, credRows)}
${section(`Access Policies (${(assignedPolicies ?? []).length})`, policyRowsHtml)}
<div class="footer">Harpers Preserve HOA — Access Management System — CONFIDENTIAL</div>
</body></html>`;
              const win = window.open("", "_blank", "width=800,height=900");
              if (!win) return;
              win.document.write(html);
              win.document.close();
              win.focus();
              setTimeout(() => { win.print(); }, 400);
            }}>
              <Printer className="w-4 h-4 mr-2" />
              Print
            </Button>
            <Button
              onClick={resident.isPendingRegistration !== false && resident.selfRegistered ? () => setShowSyncConfirm(true) : handleSync}
              disabled={syncMutation.isPending}
              variant="outline"
              data-testid="btn-sync"
            >
              <RefreshCw className={`w-4 h-4 mr-2 ${syncMutation.isPending ? 'animate-spin' : ''}`} />
              Sync to UniFi
            </Button>
            <Button variant="outline" onClick={() => setDryRunIds([resident.id])} data-testid="btn-sync-dry-run">
              <FlaskConical className="w-4 h-4 mr-2" />
              Dry run
            </Button>
            <SyncDryRunDialog residentIds={dryRunIds ?? []} open={dryRunIds !== null} onOpenChange={(o) => { if (!o) setDryRunIds(null); }} />
          </div>
        </div>

        {resident.syncError && resident.syncStatus === "error" && (
          <div className="bg-destructive/10 text-destructive px-4 py-3 rounded-md text-sm flex items-start border border-destructive/20">
            <Shield className="w-5 h-5 mr-2 shrink-0 mt-0.5" />
            <div className="min-w-0 flex-1">
              <p className="font-semibold">Sync Error</p>
              <p className="line-clamp-3 break-all text-xs mt-0.5 opacity-80" title={resident.syncError}>{resident.syncError}</p>
            </div>
          </div>
        )}
        {resident.syncError && resident.syncStatus === "synced" && (
          <div className="bg-yellow-50 text-yellow-800 dark:bg-yellow-900/20 dark:text-yellow-300 px-4 py-3 rounded-md text-sm flex items-start border border-yellow-200 dark:border-yellow-800">
            <AlertTriangle className="w-5 h-5 mr-2 shrink-0 mt-0.5" />
            <div className="min-w-0 flex-1">
              <p className="font-semibold">Partial Sync — Some Sites Not Connected</p>
              <p className="line-clamp-3 break-all text-xs mt-0.5 opacity-80" title={resident.syncError}>{resident.syncError}</p>
            </div>
          </div>
        )}

        {resident.isPendingRegistration && (
          <div className="flex items-start gap-3 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3.5">
            <AlertTriangle className="h-5 w-5 mt-0.5 shrink-0 text-amber-600" />
            <div className="flex-1 min-w-0">
              <p className="font-semibold text-amber-900 text-sm">Pending Staff Review</p>
              <p className="text-sm text-amber-700 mt-0.5">
                This resident submitted a self-registration and has not been reviewed yet.
                Verify their details, assign credentials and access policies, then sync when ready.
              </p>
            </div>
            <Link href={pendingQueueHref}>
              <Button variant="outline" size="sm" className="border-amber-400 text-amber-800 hover:bg-amber-100 shrink-0">
                Back to queue
              </Button>
            </Link>
          </div>
        )}

        <Tabs defaultValue="profile" className="w-full">
          <TabsList className={`grid w-full mb-8 ${resident.residentType === "tenant" ? "grid-cols-6" : "grid-cols-5"}`}>
            <TabsTrigger value="profile">Profile</TabsTrigger>
            <TabsTrigger value="sites">
              Sites ({siteAccess?.filter(s => s.syncStatus === "synced").length || 0}/{siteAccess?.length || 0})
            </TabsTrigger>
            <TabsTrigger value="vehicles">Vehicles ({vehicles?.length || 0})</TabsTrigger>
            <TabsTrigger value="credentials">Credentials ({credentials?.length || 0})</TabsTrigger>
            <TabsTrigger value="policies">Policies ({assignedPolicies?.length || 0})</TabsTrigger>
            {resident.residentType === "tenant" && (
              <TabsTrigger value="lease">Lease</TabsTrigger>
            )}
          </TabsList>
          
          <TabsContent value="profile" className="space-y-4">
            <Card>
              <CardHeader className="flex flex-row items-center justify-between">
                <div>
                  <CardTitle>Personal Details</CardTitle>
                  <CardDescription>Basic information and contact details.</CardDescription>
                </div>
                {!isEditing ? (
                  <Button variant="outline" size="sm" onClick={startEditing} data-testid="btn-edit-profile">
                    Edit Profile
                  </Button>
                ) : (
                  <div className="flex gap-2">
                    <Button variant="ghost" size="sm" onClick={() => setIsEditing(false)}>Cancel</Button>
                    <Button size="sm" onClick={handleUpdate} disabled={updateMutation.isPending} data-testid="btn-save-profile">
                      <Save className="w-4 h-4 mr-2" /> Save
                    </Button>
                  </div>
                )}
              </CardHeader>
              <CardContent>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-x-8 gap-y-6">
                  {isEditing ? (
                    <>
                      <div className="space-y-2">
                        <Label>First Name</Label>
                        <Input value={formData.firstName} onChange={e => setFormData({...formData, firstName: e.target.value.charAt(0).toUpperCase() + e.target.value.slice(1)})} />
                      </div>
                      <div className="space-y-2">
                        <Label>Last Name</Label>
                        <Input value={formData.lastName} onChange={e => setFormData({...formData, lastName: e.target.value.charAt(0).toUpperCase() + e.target.value.slice(1)})} />
                      </div>
                      <div className="space-y-2">
                        <Label>Email</Label>
                        <Input value={formData.email} onChange={e => setFormData({...formData, email: e.target.value})} type="email" />
                      </div>
                      <div className="space-y-2">
                        <Label>Phone</Label>
                        <Input value={formData.phone} onChange={e => setFormData({...formData, phone: e.target.value})} />
                      </div>
                      <div className="space-y-2">
                        <Label>Role</Label>
                        <Select value={formData.role} onValueChange={v => setFormData({...formData, role: v})}>
                          <SelectTrigger>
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
                      <div className="space-y-2 md:col-span-2">
                        <Label>Address</Label>
                        <Input value={formData.address} onChange={e => setFormData({...formData, address: e.target.value.replace(/(?:^|\s)\S/g, c => c.toUpperCase())})} />
                      </div>
                      {formData.role === "resident" && (
                        <div className="space-y-2 md:col-span-2">
                          <Label>Household exception reason <span className="text-muted-foreground text-xs">(only when needed)</span></Label>
                          <Input
                            value={formData.householdExceptionReason ?? ""}
                            onChange={e => setFormData({ ...formData, householdExceptionReason: e.target.value })}
                            placeholder="Required only to override a household identity conflict"
                          />
                          <p className="text-xs text-muted-foreground">
                            Any used exception is recorded in the activity log.
                          </p>
                        </div>
                      )}
                      <div className="space-y-2 md:col-span-2">
                        <Label>Notes</Label>
                        <Input value={formData.notes} onChange={e => setFormData({...formData, notes: e.target.value})} />
                      </div>
                      <div className="md:col-span-2 pt-2">
                        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground border-b pb-1 mb-3">Secondary Contact</p>
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                          <div className="space-y-2">
                            <Label>First Name</Label>
                            <Input value={formData.secFirstName} onChange={e => setFormData({...formData, secFirstName: e.target.value.charAt(0).toUpperCase() + e.target.value.slice(1)})} placeholder="Optional" />
                          </div>
                          <div className="space-y-2">
                            <Label>Last Name</Label>
                            <Input value={formData.secLastName} onChange={e => setFormData({...formData, secLastName: e.target.value.charAt(0).toUpperCase() + e.target.value.slice(1)})} placeholder="Optional" />
                          </div>
                          <div className="space-y-2 md:col-span-2">
                            <Label>Address</Label>
                            <Input value={formData.secAddress} onChange={e => setFormData({...formData, secAddress: e.target.value.replace(/(?:^|\s)\S/g, c => c.toUpperCase())})} placeholder="Optional" />
                          </div>
                          <div className="space-y-2">
                            <Label>Email</Label>
                            <Input value={formData.secEmail} onChange={e => setFormData({...formData, secEmail: e.target.value})} type="email" placeholder="Optional" />
                          </div>
                          <div className="space-y-2">
                            <Label>Phone</Label>
                            <Input value={formData.secPhone} onChange={e => setFormData({...formData, secPhone: e.target.value})} placeholder="Optional" />
                          </div>
                        </div>
                      </div>
                    </>
                  ) : (
                    <>
                      <div>
                        <p className="text-sm font-medium text-muted-foreground">Full Name</p>
                        <p className="text-base">{resident.firstName} {resident.lastName}</p>
                      </div>
                      <div>
                        <p className="text-sm font-medium text-muted-foreground">Contact</p>
                        <p className="text-base">{resident.email}</p>
                        <p className="text-base">{resident.phone}</p>
                      </div>
                      <div>
                        <p className="text-sm font-medium text-muted-foreground">Address</p>
                        <p className="text-base">{resident.address}</p>
                      </div>
                      <div>
                        <p className="text-sm font-medium text-muted-foreground">System Details</p>
                        <p className="text-base">Added: {new Date(resident.createdAt).toLocaleDateString()}</p>
                        {resident.syncedAt && <p className="text-base">Last Synced: {new Date(resident.syncedAt).toLocaleString()}</p>}
                      </div>
                      {resident.notes && (
                        <div className="md:col-span-2">
                          <p className="text-sm font-medium text-muted-foreground">Notes</p>
                          <p className="text-base bg-muted p-3 rounded-md mt-1">{resident.notes}</p>
                        </div>
                      )}
                      {(resident.secFirstName || resident.secLastName || resident.secEmail) && (
                        <div className="md:col-span-2 pt-2">
                          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground border-b pb-1 mb-3">Secondary Contact</p>
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-x-8 gap-y-3">
                            {(resident.secFirstName || resident.secLastName) && (
                              <div>
                                <p className="text-sm font-medium text-muted-foreground">Full Name</p>
                                <p className="text-base">{[resident.secFirstName, resident.secLastName].filter(Boolean).join(" ")}</p>
                              </div>
                            )}
                            {(resident.secEmail || resident.secPhone) && (
                              <div>
                                <p className="text-sm font-medium text-muted-foreground">Contact</p>
                                {resident.secEmail && <p className="text-base">{resident.secEmail}</p>}
                                {resident.secPhone && <p className="text-base">{resident.secPhone}</p>}
                              </div>
                            )}
                            {resident.secAddress && (
                              <div className="md:col-span-2">
                                <p className="text-sm font-medium text-muted-foreground">Address</p>
                                <p className="text-base text-muted-foreground">{resident.secAddress}</p>
                              </div>
                            )}
                          </div>
                        </div>
                      )}
                    </>
                  )}
                </div>
              </CardContent>
            </Card>
          </TabsContent>

          {/* ── SITES TAB ── */}
          <TabsContent value="sites" className="space-y-4">
            <Card>
              <CardHeader className="flex flex-row items-center justify-between">
                <div>
                  <CardTitle className="flex items-center gap-2">
                    <Server className="w-5 h-5" />
                    UniFi Site Access
                  </CardTitle>
                  <CardDescription>
                    Which UniFi controllers this resident is registered on. Hit "Sync to UniFi" to push changes.
                  </CardDescription>
                </div>
              </CardHeader>
              <CardContent>
                {isSiteAccessLoading ? (
                  <div className="space-y-3">
                    <Skeleton className="h-16 w-full" />
                    <Skeleton className="h-16 w-full" />
                  </div>
                ) : !siteAccess || siteAccess.length === 0 ? (
                  <div className="text-center py-8 text-muted-foreground border-2 border-dashed rounded-lg">
                    <Server className="w-8 h-8 mx-auto mb-2 opacity-50" />
                    <p>No active UniFi sites configured</p>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {siteAccess.map((entry) => {
                      const synced = entry.syncStatus === "synced";
                      const error = entry.syncStatus === "error";
                      const pending = entry.syncStatus === "pending";
                      const tokenConfigured = !entry.syncError?.includes("token not configured");
                      return (
                        <div
                          key={entry.siteId}
                          className={`flex items-center gap-4 p-4 rounded-lg border ${
                            synced ? "bg-green-50 border-green-200 dark:bg-green-950/20 dark:border-green-900"
                            : error ? "bg-red-50 border-red-200 dark:bg-red-950/20 dark:border-red-900"
                            : pending ? "bg-yellow-50 border-yellow-200 dark:bg-yellow-950/20 dark:border-yellow-900"
                            : "bg-muted/30 border-dashed"
                          }`}
                        >
                          <div className="shrink-0">
                            {synced ? (
                              <CheckCircle2 className="w-6 h-6 text-green-600 dark:text-green-400" />
                            ) : error ? (
                              <XCircle className="w-6 h-6 text-red-500" />
                            ) : pending ? (
                              <Clock className="w-6 h-6 text-yellow-500" />
                            ) : (
                              <div className="w-6 h-6 rounded-full border-2 border-muted-foreground/30" />
                            )}
                          </div>
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <p className="font-semibold text-sm">{entry.site.name}</p>
                              <Badge
                                variant="outline"
                                className={`text-xs border-none capitalize ${
                                  synced ? "bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-300"
                                  : error ? "bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-300"
                                  : pending ? "bg-yellow-100 text-yellow-800 dark:bg-yellow-900/30 dark:text-yellow-300"
                                  : "bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-300"
                                }`}
                              >
                                {entry.syncStatus.replace("_", " ")}
                              </Badge>
                              {!tokenConfigured && (
                                <Badge variant="outline" className="text-xs border-none bg-orange-100 text-orange-700 dark:bg-orange-900/30 dark:text-orange-300">
                                  Bridge not connected
                                </Badge>
                              )}
                            </div>
                            <p className="text-xs text-muted-foreground mt-0.5">
                              {entry.site.host}:{entry.site.port}
                              {synced && entry.unifiUserId && (
                                <> &nbsp;·&nbsp; ID: <code className="font-mono">{entry.unifiUserId.slice(0, 8)}…</code></>
                              )}
                              {synced && entry.syncedAt && (
                                <> &nbsp;·&nbsp; Last synced: {new Date(entry.syncedAt).toLocaleString()}</>
                              )}
                            </p>
                            {error && entry.syncError && (
                              <p className="text-xs text-red-600 dark:text-red-400 mt-1 truncate">{entry.syncError}</p>
                            )}
                              {entry.syncStatus === "error" && <GateLinkButton id={id} siteId={entry.siteId} siteName={entry.site.name} message={entry.syncError} />}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="vehicles" className="space-y-4">
            <Card>
              <CardHeader className="flex flex-row items-center justify-between">
                <div>
                  <CardTitle>Registered Vehicles</CardTitle>
                  <CardDescription>Manage authorized vehicles for this resident.</CardDescription>
                </div>
                <Dialog open={isAddVehicleOpen} onOpenChange={setIsAddVehicleOpen}>
                  <DialogTrigger asChild>
                    <Button size="sm" data-testid="btn-add-vehicle"><Plus className="w-4 h-4 mr-2" /> Add Vehicle</Button>
                  </DialogTrigger>
                  <DialogContent>
                    <form onSubmit={handleAddVehicle}>
                      <DialogHeader>
                        <DialogTitle>Add Vehicle</DialogTitle>
                        <DialogDescription>Register a new vehicle for {resident.firstName}.</DialogDescription>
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
                            <Label>Toll Tag / EZ-Tag #</Label>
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
                            <Input name="tollTagNumber" placeholder="Toll Tag number" onChange={(e) => { e.target.value = e.target.value.toUpperCase(); }} />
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
              </CardHeader>

              {/* Edit Vehicle Dialog */}
              <Dialog open={!!editingVehicle} onOpenChange={(open) => { if (!open) { setEditingVehicle(null); setEditVehicleEzTag(""); } }}>
                <DialogContent>
                  <form onSubmit={handleUpdateVehicle}>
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
                          <Label>Toll Tag / EZ-Tag #</Label>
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
                          <Input name="tollTagNumber" defaultValue={editingVehicle?.tollTagNumber ?? ""} placeholder="Toll Tag number" onChange={(e) => { e.target.value = e.target.value.toUpperCase(); }} />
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

              <CardContent>
                {isVehiclesLoading ? <Skeleton className="h-20 w-full" /> : vehicles?.length === 0 ? (
                  <div className="text-center py-8 text-muted-foreground border-2 border-dashed rounded-lg">
                    <Car className="w-8 h-8 mx-auto mb-2 opacity-50" />
                    <p>No vehicles registered</p>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {vehicles?.map(vehicle => (
                      <div key={vehicle.id} className="flex items-center justify-between p-4 border rounded-lg bg-card" data-testid={`vehicle-${vehicle.id}`}>
                        <div className="flex items-center gap-4">
                          <div className="bg-muted p-2 rounded-md"><Car className="w-5 h-5" /></div>
                          <div>
                            <p className="font-bold text-lg tracking-wider">{vehicle.licensePlate} <span className="text-sm font-normal text-muted-foreground">{vehicle.state}</span></p>
                            <p className="text-sm text-muted-foreground capitalize">{vehicle.color} {vehicle.make} {vehicle.model}</p>
                            {vehicle.rfidTag && (() => {
                              const hex = ezTagToWiegand26Hex(vehicle.rfidTag);
                              return hex ? (
                                <p className="text-xs text-muted-foreground font-mono mt-0.5">
                                  EZ-Tag {vehicle.rfidTag} · Wiegand: <span className="text-foreground font-semibold">{hex}</span>
                                </p>
                              ) : (
                                <p className="text-xs text-muted-foreground mt-0.5">EZ-Tag: {vehicle.rfidTag}</p>
                              );
                            })()}
                          </div>
                        </div>
                        <div className="flex items-center gap-1">
                          <Button variant="ghost" size="icon" onClick={() => { setEditingVehicle(vehicle); setEditVehicleEzTag(vehicle.rfidTag ?? ""); }}>
                            <Pencil className="w-4 h-4" />
                          </Button>
                          <Button variant="ghost" size="icon" className="text-destructive hover:bg-destructive/10 hover:text-destructive" onClick={() => handleDeleteVehicle(vehicle.id)}>
                            <Trash2 className="w-4 h-4" />
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="credentials" className="space-y-4">
            <Card>
              <CardHeader className="flex flex-row items-center justify-between">
                <div>
                  <CardTitle>Access Credentials</CardTitle>
                  <CardDescription>PINs, NFC cards, and mobile app access.</CardDescription>
                </div>
                <Dialog open={isAddCredentialOpen} onOpenChange={(o) => { setIsAddCredentialOpen(o); if (!o) { setCredType("pin"); setUseCustomPin(false); } }}>
                  <DialogTrigger asChild>
                    <Button size="sm" data-testid="btn-add-credential"><Plus className="w-4 h-4 mr-2" /> Add Credential</Button>
                  </DialogTrigger>
                  <DialogContent>
                    <form onSubmit={handleAddCredential}>
                      <DialogHeader>
                        <DialogTitle>Add Credential</DialogTitle>
                        <DialogDescription>Assign a new access credential.</DialogDescription>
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
                                id="customPinToggleDetail"
                                checked={useCustomPin}
                                onChange={(e) => setUseCustomPin(e.target.checked)}
                                className="h-4 w-4 rounded border-input accent-primary"
                              />
                              <label htmlFor="customPinToggleDetail" className="text-sm cursor-pointer select-none">Enter a custom PIN</label>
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
                        <Button type="submit" disabled={createCredential.isPending}>Add Credential</Button>
                      </DialogFooter>
                    </form>
                  </DialogContent>
                </Dialog>
              </CardHeader>
              <CardContent>
                {isCredentialsLoading ? <Skeleton className="h-20 w-full" /> : credentials?.length === 0 ? (
                  <div className="text-center py-8 text-muted-foreground border-2 border-dashed rounded-lg">
                    <Key className="w-8 h-8 mx-auto mb-2 opacity-50" />
                    <p>No credentials assigned</p>
                  </div>
                ) : (
                  <div className="grid gap-3 sm:grid-cols-2">
                    {credentials?.map(cred => (
                      <div key={cred.id} className="flex items-center justify-between p-4 border rounded-lg bg-card" data-testid={`credential-${cred.id}`}>
                        <div className="flex items-center gap-3">
                          <div className="bg-muted p-2 rounded-md"><Key className="w-4 h-4" /></div>
                          <div>
                            <p className="font-medium capitalize">{cred.type.replace('_', ' ')} <Badge variant="secondary" className="ml-2 font-normal text-xs">{cred.label || "Unnamed"}</Badge></p>
                            {cred.type === 'pin' && (
                              <div className="flex items-center gap-1.5 mt-1">
                                <span className="text-sm font-mono text-muted-foreground">
                                  {revealedPins.has(cred.id) ? (cred.pinValue ?? "—") : "••••••"}
                                </span>
                                <button onClick={() => togglePinReveal(cred.id)} className="text-muted-foreground hover:text-foreground transition-colors" title={revealedPins.has(cred.id) ? "Hide PIN" : "Show PIN"}>
                                  {revealedPins.has(cred.id) ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                                </button>
                              </div>
                            )}
                          </div>
                        </div>
                        <Button variant="ghost" size="icon" className="text-destructive hover:bg-destructive/10 hover:text-destructive" onClick={() => handleDeleteCredential(cred.id)}>
                          <Trash2 className="w-4 h-4" />
                        </Button>
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="policies" className="space-y-4">
            <Card>
              <CardHeader className="flex flex-row items-center justify-between">
                <div>
                  <CardTitle>Access Policies</CardTitle>
                  <CardDescription>Locations this resident is permitted to access.</CardDescription>
                </div>
                <Dialog open={isAssignPolicyOpen} onOpenChange={setIsAssignPolicyOpen}>
                  <DialogTrigger asChild>
                    <Button size="sm" data-testid="btn-assign-policy"><Plus className="w-4 h-4 mr-2" /> Assign Policy</Button>
                  </DialogTrigger>
                  <DialogContent>
                    <form onSubmit={handleAssignPolicy}>
                      <DialogHeader>
                        <DialogTitle>Assign Policy</DialogTitle>
                        <DialogDescription>Grant access to specific community locations.</DialogDescription>
                      </DialogHeader>
                      <div className="grid gap-4 py-4">
                        <div className="space-y-2">
                          <Label>Select Policy</Label>
                          <Select name="policyId" required>
                            <SelectTrigger><SelectValue placeholder="Choose policy" /></SelectTrigger>
                            <SelectContent>
                              {unassignedPolicies.length === 0 ? (
                                <SelectItem value="none" disabled>All policies assigned</SelectItem>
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
                        <Button type="submit" disabled={assignPolicy.isPending || unassignedPolicies.length === 0}>Assign</Button>
                      </DialogFooter>
                    </form>
                  </DialogContent>
                </Dialog>
              </CardHeader>
              <CardContent>
                {isPoliciesLoading ? <Skeleton className="h-20 w-full" /> : assignedPolicies?.length === 0 ? (
                  <div className="text-center py-8 text-muted-foreground border-2 border-dashed rounded-lg">
                    <Shield className="w-8 h-8 mx-auto mb-2 opacity-50" />
                    <p>No access policies assigned</p>
                  </div>
                ) : (
                  <div className="grid gap-3 sm:grid-cols-2">
                    {assignedPolicies?.map(ap => (
                      <div key={ap.id} className="flex items-center justify-between p-4 border rounded-lg bg-card" data-testid={`assigned-policy-${ap.id}`}>
                        <div className="flex items-center gap-3">
                          <div className="bg-primary/10 p-2 rounded-md"><Shield className="w-4 h-4 text-primary" /></div>
                          <div>
                            <p className="font-medium">{ap.policy?.name || `Policy #${ap.policyId}`}</p>
                            <p className="text-xs text-muted-foreground">Assigned {new Date(ap.assignedAt).toLocaleDateString()}</p>
                          </div>
                        </div>
                        {/* Note: In a real app there would be an unassign function here, but we lack the hook in this mockup */}
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          {resident.residentType === "tenant" && (
            <TabsContent value="lease" className="space-y-4">
              {!tenantReg ? (
                <Card>
                  <CardContent className="py-12 text-center text-muted-foreground">
                    <FileText className="w-8 h-8 mx-auto mb-3 opacity-40" />
                    <p className="font-medium">No lease registration found</p>
                    <p className="text-sm mt-1">This tenant has not submitted a registration yet.</p>
                  </CardContent>
                </Card>
              ) : (
                <>
                  {/* Status + actions */}
                  <Card>
                    <CardHeader className="flex flex-row items-center justify-between pb-3">
                      <div>
                        <CardTitle className="text-base">Registration Status</CardTitle>
                        <CardDescription>Submitted {new Date(tenantReg.createdAt).toLocaleDateString()}</CardDescription>
                      </div>
                      <div className="flex items-center gap-2">
                        {tenantReg.status === "pending_review" && (
                          <Badge className="bg-amber-100 text-amber-800 border border-amber-300">Pending Review</Badge>
                        )}
                        {tenantReg.status === "approved" && (
                          <Badge className="bg-green-100 text-green-800 border border-green-300">Approved</Badge>
                        )}
                        {tenantReg.status === "rejected" && (
                          <Badge className="bg-red-100 text-red-800 border border-red-300">Rejected</Badge>
                        )}
                      </div>
                    </CardHeader>
                    {tenantReg.status === "pending_review" && (
                      <CardContent className="flex gap-2 pt-0">
                        <Dialog>
                          <DialogTrigger asChild>
                            <Button size="sm" className="bg-green-600 hover:bg-green-700 text-white gap-1.5">
                              <CheckCircle2 className="w-4 h-4" /> Approve
                            </Button>
                          </DialogTrigger>
                          <DialogContent>
                            <DialogHeader>
                              <DialogTitle>Approve Tenant Registration</DialogTitle>
                              <DialogDescription>Enter the confirmed lease dates to approve this registration.</DialogDescription>
                            </DialogHeader>
                            <form id="approve-form" onSubmit={async (e) => {
                              e.preventDefault();
                              const fd = new FormData(e.currentTarget);
                              try {
                                await approveTenant.mutateAsync({ id: tenantReg.id, data: { leaseStart: fd.get("leaseStart") as string, leaseEnd: fd.get("leaseEnd") as string } });
                                void refetchTenantRegs();
                                queryClient.invalidateQueries({ queryKey: getGetResidentQueryKey(id) });
                                toast({ title: "Tenant registration approved" });
                              } catch {
                                toast({ title: "Failed to approve registration", variant: "destructive" });
                              }
                            }} className="space-y-4">
                              <div className="grid grid-cols-2 gap-4">
                                <div className="space-y-1.5">
                                  <Label htmlFor="leaseStart">Lease Start</Label>
                                  <Input id="leaseStart" name="leaseStart" type="date" defaultValue={tenantReg.leaseStart ?? ""} required />
                                </div>
                                <div className="space-y-1.5">
                                  <Label htmlFor="leaseEnd">Lease End</Label>
                                  <Input id="leaseEnd" name="leaseEnd" type="date" defaultValue={tenantReg.leaseEnd ?? ""} required />
                                </div>
                              </div>
                              <div className="flex items-start gap-3 rounded-lg border border-blue-200 bg-blue-50 px-4 py-3">
                                <input
                                  id="physicalDoc"
                                  name="physicalDoc"
                                  type="checkbox"
                                  className="mt-0.5 h-4 w-4 rounded border-gray-300 accent-blue-600"
                                />
                                <Label htmlFor="physicalDoc" className="text-sm text-blue-900 cursor-pointer font-normal leading-snug">
                                  <span className="font-semibold">Physical document received</span>
                                  <br />
                                  Tenant submitted their lease agreement in person — no digital upload required.
                                </Label>
                              </div>
                            </form>
                            <DialogFooter>
                              <Button form="approve-form" type="submit" disabled={approveTenant.isPending} className="bg-green-600 hover:bg-green-700 text-white">
                                {approveTenant.isPending ? "Approving…" : "Approve"}
                              </Button>
                            </DialogFooter>
                          </DialogContent>
                        </Dialog>
                        <Button size="sm" variant="outline" className="border-red-300 text-red-700 hover:bg-red-50 gap-1.5" onClick={() => setShowRejectDialog(true)}>
                          <XCircle className="w-4 h-4" /> Reject
                        </Button>
                      </CardContent>
                    )}
                    {tenantReg.status === "approved" && tenantReg.approvedAt && (
                      <CardContent className="pt-0 text-sm text-muted-foreground">
                        Approved {new Date(tenantReg.approvedAt).toLocaleDateString()} by {tenantReg.approvedBy ?? "staff"}
                        {tenantReg.leaseExpiresAt && (
                          <span className="ml-2">· Expires {new Date(tenantReg.leaseExpiresAt).toLocaleDateString()}</span>
                        )}
                      </CardContent>
                    )}
                    {tenantReg.status === "rejected" && tenantReg.rejectedAt && (
                      <CardContent className="pt-0 text-sm text-muted-foreground">
                        Rejected {new Date(tenantReg.rejectedAt).toLocaleDateString()}
                        {tenantReg.rejectedReason && <span className="ml-2">· {tenantReg.rejectedReason}</span>}
                      </CardContent>
                    )}
                  </Card>

                  {/* Landlord + Lease info */}
                  <Card>
                    <CardHeader>
                      <CardTitle className="text-base">Lease Details</CardTitle>
                    </CardHeader>
                    <CardContent className="grid grid-cols-2 gap-x-8 gap-y-4 text-sm">
                      <div>
                        <p className="text-muted-foreground text-xs uppercase tracking-wide mb-1">Landlord</p>
                        <p className="font-medium">{tenantReg.landlordName || "—"}</p>
                        {tenantReg.landlordPhone && <p className="text-muted-foreground">{tenantReg.landlordPhone}</p>}
                        {tenantReg.landlordEmail && <p className="text-muted-foreground">{tenantReg.landlordEmail}</p>}
                      </div>
                      <div>
                        <p className="text-muted-foreground text-xs uppercase tracking-wide mb-1">Property Address</p>
                        <p className="font-medium">{tenantReg.propertyAddress || tenantReg.address || "—"}</p>
                      </div>
                      <div>
                        <p className="text-muted-foreground text-xs uppercase tracking-wide mb-1">Lease Start</p>
                        <p className="font-medium">{tenantReg.leaseStart ? new Date(tenantReg.leaseStart).toLocaleDateString() : "—"}</p>
                      </div>
                      <div>
                        <p className="text-muted-foreground text-xs uppercase tracking-wide mb-1">Lease End</p>
                        <p className="font-medium">{tenantReg.leaseEnd ? new Date(tenantReg.leaseEnd).toLocaleDateString() : "—"}</p>
                      </div>
                      {tenantReg.notes && (
                        <div className="col-span-2">
                          <p className="text-muted-foreground text-xs uppercase tracking-wide mb-1">Notes</p>
                          <p>{tenantReg.notes}</p>
                        </div>
                      )}
                    </CardContent>
                  </Card>

                  {/* Lease document */}
                  <Card>
                    <CardHeader className="flex flex-row items-center justify-between pb-3">
                      <div>
                        <CardTitle className="text-base">Lease Document</CardTitle>
                        <CardDescription>PDF or image uploaded with the registration</CardDescription>
                      </div>
                      <div className="flex gap-2">
                        {tenantReg.leaseDocumentPath && (
                          <a href={`/api/tenants/${tenantReg.id}/lease-document`} target="_blank" rel="noreferrer">
                            <Button variant="outline" size="sm" className="gap-1.5">
                              <Download className="w-4 h-4" /> Download
                            </Button>
                          </a>
                        )}
                        <Button variant="outline" size="sm" className="gap-1.5" onClick={() => leaseFileRef.current?.click()}>
                          <Upload className="w-4 h-4" /> {tenantReg.leaseDocumentPath ? "Replace" : "Upload"}
                        </Button>
                        <input
                          ref={leaseFileRef}
                          type="file"
                          accept="application/pdf,image/jpeg,image/png,image/webp"
                          className="hidden"
                          onChange={async (e) => {
                            const file = e.target.files?.[0];
                            if (!file) return;
                            const formData = new FormData();
                            formData.append("leaseDocument", file);
                            try {
                              await uploadLease.mutateAsync({ id: tenantReg.id, data: formData as any });
                              void refetchTenantRegs();
                              toast({ title: "Lease document uploaded" });
                            } catch {
                              toast({ title: "Upload failed", variant: "destructive" });
                            } finally {
                              e.target.value = "";
                            }
                          }}
                        />
                      </div>
                    </CardHeader>
                    <CardContent>
                      {tenantReg.leaseDocumentPath ? (
                        <div className="flex items-center gap-3 rounded-lg border bg-muted/30 px-4 py-3">
                          <FileText className="w-5 h-5 text-muted-foreground shrink-0" />
                          <span className="text-sm font-medium truncate">{tenantReg.leaseDocumentOriginalName ?? "Lease document"}</span>
                          {uploadLease.isPending && <span className="ml-auto text-xs text-muted-foreground">Uploading…</span>}
                        </div>
                      ) : (
                        <div className="flex flex-col items-center justify-center py-8 text-center text-muted-foreground border border-dashed rounded-lg">
                          <FileText className="w-8 h-8 mb-2 opacity-40" />
                          <p className="text-sm">No lease document on file</p>
                          <p className="text-xs mt-1">Click Upload to add one (PDF or image, max 10 MB)</p>
                        </div>
                      )}
                    </CardContent>
                  </Card>
                </>
              )}
            </TabsContent>
          )}
        </Tabs>
      </div>

      <AlertDialog open={showRejectDialog} onOpenChange={setShowRejectDialog}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Reject tenant registration?</AlertDialogTitle>
            <AlertDialogDescription>
              Please provide a reason so the tenant knows what to correct.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="px-6 pb-2">
            <Input
              placeholder="Reason for rejection…"
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
            />
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => setRejectReason("")}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={async () => {
                if (!tenantReg) return;
                try {
                  await rejectTenant.mutateAsync({ id: tenantReg.id, data: { reason: rejectReason } });
                  void refetchTenantRegs();
                  toast({ title: "Registration rejected" });
                } catch {
                  toast({ title: "Failed to reject registration", variant: "destructive" });
                } finally {
                  setRejectReason("");
                  setShowRejectDialog(false);
                }
              }}
            >
              Reject
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={showSyncConfirm} onOpenChange={setShowSyncConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Sync pending-review resident?</AlertDialogTitle>
            <AlertDialogDescription>
              {resident.firstName} {resident.lastName} submitted a self-registration and is still pending staff review.
              Have you verified their details and confirmed they should have gate access?
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => { setShowSyncConfirm(false); void handleSync(); }}>
              Yes, sync to UniFi
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Layout>
  );
}
