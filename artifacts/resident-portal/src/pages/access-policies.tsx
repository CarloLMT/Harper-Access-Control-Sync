import { useState } from "react";
import {
  useListAccessPolicies, getListAccessPoliciesQueryKey,
  useCreateAccessPolicy,
  useUpdateAccessPolicy,
  useDeleteAccessPolicy,
  useFetchUnifiPolicies,
  useSyncAccessPoliciesFromUnifi,
  useListGroups, getListGroupsQueryKey,
  useSyncGroupsFromUnifi,
  useGetSyncStatus,
  useDedupPolicies,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { Layout } from "@/components/layout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Shield, Plus, Edit, Trash2, MapPin, RefreshCw, Users, Copy } from "lucide-react";
import { Textarea } from "@/components/ui/textarea";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

export default function AccessPolicies() {
  const { toast } = useToast();
  const queryClient = useQueryClient();

  // ── Site filter ──
  const [syncedSiteFilter, setSyncedSiteFilter] = useState<Set<string>>(new Set());
  const { data: siteData } = useGetSyncStatus();
  const activeSites = siteData?.sites ?? [];

  // ── Groups ──
  const { data: groups, isLoading: isGroupsLoading } = useListGroups();
  const syncGroupsMutation = useSyncGroupsFromUnifi();

  // ── Access Policies ──
  const { data: policies, isLoading: isPoliciesLoading } = useListAccessPolicies(
    syncedSiteFilter.size > 0 ? { syncedSite: Array.from(syncedSiteFilter).sort().join(",") } : undefined,
  );
  const { data: unifiPolicies } = useFetchUnifiPolicies();

  const createMutation = useCreateAccessPolicy();
  const updateMutation = useUpdateAccessPolicy();
  const deleteMutation = useDeleteAccessPolicy();
  const syncPoliciesMutation = useSyncAccessPoliciesFromUnifi();

  const dedupMutation = useDedupPolicies();
  const [showDedupConfirm, setShowDedupConfirm] = useState(false);

  const [isAddOpen, setIsAddOpen] = useState(false);
  const [isEditOpen, setIsEditOpen] = useState(false);
  const [deleteId, setDeleteId] = useState<number | null>(null);
  const [editPolicy, setEditPolicy] = useState<any>(null);

  const LOCATIONS = [
    "main_gate_1", "main_gate_2", "pool_gate",
    "amenity_a", "amenity_b", "amenity_c", "amenity_d", "all_access"
  ];

  // ── Handlers: Groups ──
  const handleSyncGroups = async () => {
    try {
      const result = await syncGroupsMutation.mutateAsync();
      queryClient.invalidateQueries({ queryKey: getListGroupsQueryKey() });
      const parts: string[] = [];
      if (result.created > 0) parts.push(`${result.created} new`);
      if (result.updated > 0) parts.push(`${result.updated} updated`);
      toast({
        title: "Groups synced from UniFi",
        description: parts.length > 0 ? parts.join(", ") : `${result.groups.length} groups up to date`,
      });
    } catch {
      toast({ title: "Sync failed", description: "Could not reach UniFi — check site connectivity.", variant: "destructive" });
    }
  };

  // ── Handlers: Access Policies ──
  const handleCreate = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    try {
      const unifiPolicyIdCreate = fd.get("unifiPolicyId") as string;
      await createMutation.mutateAsync({
        data: {
          name: fd.get("name") as string,
          description: fd.get("description") as string,
          location: fd.get("location") as any,
          unifiPolicyId: unifiPolicyIdCreate && unifiPolicyIdCreate !== "none" ? unifiPolicyIdCreate : undefined,
        }
      });
      queryClient.invalidateQueries({ queryKey: getListAccessPoliciesQueryKey() });
      setIsAddOpen(false);
      toast({ title: "Policy created successfully" });
    } catch {
      toast({ title: "Failed to create policy", variant: "destructive" });
    }
  };

  const handleUpdate = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!editPolicy) return;
    const fd = new FormData(e.currentTarget);
    try {
      const unifiPolicyIdEdit = fd.get("unifiPolicyId") as string;
      await updateMutation.mutateAsync({
        id: editPolicy.id,
        data: {
          name: fd.get("name") as string,
          description: fd.get("description") as string,
          location: fd.get("location") as any,
          unifiPolicyId: unifiPolicyIdEdit && unifiPolicyIdEdit !== "none" ? unifiPolicyIdEdit : undefined,
        }
      });
      queryClient.invalidateQueries({ queryKey: getListAccessPoliciesQueryKey() });
      setIsEditOpen(false);
      toast({ title: "Policy updated successfully" });
    } catch {
      toast({ title: "Failed to update policy", variant: "destructive" });
    }
  };

  const handleDelete = async () => {
    if (!deleteId) return;
    try {
      await deleteMutation.mutateAsync({ id: deleteId });
      queryClient.invalidateQueries({ queryKey: getListAccessPoliciesQueryKey() });
      toast({ title: "Policy deleted successfully" });
    } catch {
      toast({ title: "Failed to delete policy", variant: "destructive" });
    } finally {
      setDeleteId(null);
    }
  };

  const handleSyncPolicies = async () => {
    try {
      const result = await syncPoliciesMutation.mutateAsync();
      queryClient.invalidateQueries({ queryKey: getListAccessPoliciesQueryKey() });
      toast({
        title: "Policies synced from UniFi",
        description: `${result.policies.length} active ${result.policies.length === 1 ? "policy" : "policies"}${result.deleted > 0 ? `, ${result.deleted} fake ${result.deleted === 1 ? "policy" : "policies"} removed` : ""}`,
      });
    } catch {
      toast({ title: "Sync failed", description: "Could not reach UniFi — check site connectivity.", variant: "destructive" });
    }
  };

  const handleDedup = async () => {
    try {
      const result = await dedupMutation.mutateAsync();
      setShowDedupConfirm(false);
      if (result.removed === 0) {
        toast({ title: "No duplicates found", description: "All policy assignments are already unique." });
      } else {
        toast({
          title: `Removed ${result.removed} duplicate ${result.removed === 1 ? "assignment" : "assignments"}`,
          description: `${result.affectedResidents} ${result.affectedResidents === 1 ? "resident" : "residents"} marked pending re-sync.`,
        });
      }
    } catch {
      toast({ title: "Failed to remove duplicates", variant: "destructive" });
    }
  };

  const openEdit = (p: any) => {
    setEditPolicy(p);
    setIsEditOpen(true);
  };

  return (
    <Layout>
      <div className="space-y-6">

        <div>
          <h1 className="text-3xl font-bold tracking-tight">Groups &amp; Access Policies</h1>
          <p className="text-muted-foreground mt-1">Manage UniFi user groups and access policies for Harpers Preserve HOA.</p>
        </div>

        <Tabs defaultValue="policies">
          <TabsList>
            <TabsTrigger value="policies"><Shield className="w-4 h-4 mr-2" />Access Policies</TabsTrigger>
            <TabsTrigger value="groups"><Users className="w-4 h-4 mr-2" />Groups</TabsTrigger>
          </TabsList>

          {/* ══ Access Policies tab ══════════════════════════════════════════════ */}
          <TabsContent value="policies" className="space-y-4 mt-4">
            <div className="flex items-center justify-between gap-4">
              <div>
                {activeSites.length > 0 && (
                  <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
                    <span className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Site</span>
                    {activeSites.map((site) => (
                      <label key={site.siteSlug} className="flex items-center gap-2 cursor-pointer select-none">
                        <Checkbox
                          checked={syncedSiteFilter.has(site.siteSlug)}
                          onCheckedChange={(checked) =>
                            setSyncedSiteFilter((prev) => {
                              const next = new Set(prev);
                              checked ? next.add(site.siteSlug) : next.delete(site.siteSlug);
                              return next;
                            })
                          }
                          data-testid={`checkbox-site-${site.siteSlug}`}
                        />
                        <span className="text-sm">{site.siteName}</span>
                      </label>
                    ))}
                  </div>
                )}
              </div>
              <div className="flex gap-2 shrink-0">
                <Button variant="outline" onClick={() => setShowDedupConfirm(true)} disabled={dedupMutation.isPending}>
                  <Copy className="w-4 h-4 mr-2" />
                  Remove Duplicates
                </Button>
                <Button variant="outline" onClick={handleSyncPolicies} disabled={syncPoliciesMutation.isPending}>
                  <RefreshCw className={`w-4 h-4 mr-2 ${syncPoliciesMutation.isPending ? "animate-spin" : ""}`} />
                  {syncPoliciesMutation.isPending ? "Syncing…" : "Sync from UniFi"}
                </Button>
                <Dialog open={isAddOpen} onOpenChange={setIsAddOpen}>
                  <DialogTrigger asChild>
                    <Button data-testid="btn-add-policy"><Plus className="w-4 h-4 mr-2" /> Create Policy</Button>
                  </DialogTrigger>
                  <DialogContent>
                    <form onSubmit={handleCreate}>
                      <DialogHeader>
                        <DialogTitle>Create Access Policy</DialogTitle>
                        <DialogDescription>Define a new physical access policy.</DialogDescription>
                      </DialogHeader>
                      <div className="grid gap-4 py-4">
                        <div className="space-y-2">
                          <Label>Policy Name</Label>
                          <Input name="name" required placeholder="e.g. 24/7 Pool Access" />
                        </div>
                        <div className="space-y-2">
                          <Label>Description</Label>
                          <Textarea name="description" placeholder="Optional details..." />
                        </div>
                        <div className="grid grid-cols-2 gap-4">
                          <div className="space-y-2">
                            <Label>Location Category</Label>
                            <Select name="location" defaultValue="main_gate_1">
                              <SelectTrigger><SelectValue /></SelectTrigger>
                              <SelectContent>
                                {LOCATIONS.map(loc => (
                                  <SelectItem key={loc} value={loc}>{loc.replace(/_/g, ' ').toUpperCase()}</SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          </div>
                          <div className="space-y-2">
                            <Label>UniFi Policy Mapping</Label>
                            <Select name="unifiPolicyId" defaultValue="none">
                              <SelectTrigger><SelectValue placeholder="Select UniFi Policy" /></SelectTrigger>
                              <SelectContent>
                                <SelectItem value="none">(None)</SelectItem>
                                {unifiPolicies?.map(up => (
                                  <SelectItem key={up.id} value={up.id}>{up.name}</SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          </div>
                        </div>
                      </div>
                      <DialogFooter>
                        <Button type="submit" disabled={createMutation.isPending}>Create Policy</Button>
                      </DialogFooter>
                    </form>
                  </DialogContent>
                </Dialog>
              </div>
            </div>

            <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
              {isPoliciesLoading ? (
                Array.from({ length: 6 }).map((_, i) => (
                  <Card key={i}>
                    <CardHeader className="pb-3"><Skeleton className="h-6 w-3/4" /></CardHeader>
                    <CardContent><Skeleton className="h-20 w-full" /></CardContent>
                  </Card>
                ))
              ) : policies?.length === 0 ? (
                <div className="col-span-full text-center py-12 bg-card border rounded-lg">
                  <Shield className="w-12 h-12 mx-auto mb-4 text-muted-foreground opacity-50" />
                  <h3 className="text-lg font-medium">{syncedSiteFilter.size > 0 ? "No Policies for Selected Sites" : "No Policies Defined"}</h3>
                  <p className="text-muted-foreground mt-1">{syncedSiteFilter.size > 0 ? "No access policies are assigned to residents at the selected site(s)." : "Create an access policy to start managing gate permissions."}</p>
                </div>
              ) : (
                policies?.map(policy => (
                  <Card key={policy.id} data-testid={`policy-card-${policy.id}`}>
                    <CardHeader className="pb-3 flex flex-row items-start justify-between space-y-0">
                      <div>
                        <CardTitle className="text-lg flex items-center">
                          <Shield className="w-4 h-4 mr-2 text-primary" /> {policy.name}
                        </CardTitle>
                        {policy.description && <CardDescription className="mt-1">{policy.description}</CardDescription>}
                      </div>
                      <div className="flex -mt-1.5 -mr-2">
                        <Button variant="ghost" size="icon" className="h-8 w-8" onClick={() => openEdit(policy)}>
                          <Edit className="h-4 w-4" />
                        </Button>
                        <Button variant="ghost" size="icon" className="h-8 w-8 text-destructive hover:text-destructive hover:bg-destructive/10" onClick={() => setDeleteId(policy.id)}>
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </div>
                    </CardHeader>
                    <CardContent>
                      <div className="space-y-3">
                        <div className="flex items-center justify-between text-sm">
                          <span className="text-muted-foreground flex items-center"><MapPin className="w-3.5 h-3.5 mr-1" /> Location</span>
                          <Badge variant="secondary" className="capitalize">{policy.location.replace(/_/g, ' ')}</Badge>
                        </div>
                        <div className="flex items-center justify-between text-sm">
                          <span className="text-muted-foreground">UniFi Mapping</span>
                          <span className={policy.unifiPolicyId ? "font-mono text-xs" : "text-muted-foreground italic"}>
                            {policy.unifiPolicyId ? unifiPolicies?.find(p => p.id === policy.unifiPolicyId)?.name || policy.unifiPolicyId : "Not mapped"}
                          </span>
                        </div>
                      </div>
                    </CardContent>
                  </Card>
                ))
              )}
            </div>
          </TabsContent>

          {/* ══ Groups tab ═══════════════════════════════════════════════════════ */}
          <TabsContent value="groups" className="space-y-4 mt-4">
            <div className="flex items-center justify-between">
              <p className="text-sm text-muted-foreground">UniFi user groups pulled from your Access controller.</p>
              <Button variant="outline" onClick={handleSyncGroups} disabled={syncGroupsMutation.isPending}>
                <RefreshCw className={`w-4 h-4 mr-2 ${syncGroupsMutation.isPending ? "animate-spin" : ""}`} />
                {syncGroupsMutation.isPending ? "Syncing…" : "Sync from UniFi"}
              </Button>
            </div>

            <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
              {isGroupsLoading ? (
                Array.from({ length: 4 }).map((_, i) => (
                  <Card key={i}>
                    <CardHeader className="pb-3"><Skeleton className="h-6 w-3/4" /></CardHeader>
                    <CardContent><Skeleton className="h-10 w-full" /></CardContent>
                  </Card>
                ))
              ) : groups?.length === 0 ? (
                <div className="col-span-full text-center py-10 bg-card border rounded-lg">
                  <Users className="w-10 h-10 mx-auto mb-3 text-muted-foreground opacity-40" />
                  <h3 className="text-base font-medium">No Groups Yet</h3>
                  <p className="text-sm text-muted-foreground mt-1">Click "Sync from UniFi" to pull your groups from UniFi Access.</p>
                </div>
              ) : (
                groups?.map(group => (
                  <Card key={group.id}>
                    <CardHeader className="pb-3">
                      <CardTitle className="text-base flex items-center gap-2">
                        <Users className="w-4 h-4 text-primary shrink-0" />
                        {group.name}
                      </CardTitle>
                      {group.description && (
                        <CardDescription>{group.description}</CardDescription>
                      )}
                    </CardHeader>
                    <CardContent>
                      <div className="flex items-center justify-between text-sm">
                        <span className="text-muted-foreground">UniFi Group ID</span>
                        {group.unifiGroupId ? (
                          <span className="font-mono text-xs text-muted-foreground truncate max-w-[160px]" title={group.unifiGroupId}>
                            {group.unifiGroupId}
                          </span>
                        ) : (
                          <Badge variant="outline" className="text-xs">Not mapped</Badge>
                        )}
                      </div>
                    </CardContent>
                  </Card>
                ))
              )}
            </div>
          </TabsContent>
        </Tabs>

      </div>

      {/* ── Edit Policy Dialog ── */}
      <Dialog open={isEditOpen} onOpenChange={setIsEditOpen}>
        <DialogContent>
          <form onSubmit={handleUpdate}>
            <DialogHeader>
              <DialogTitle>Edit Access Policy</DialogTitle>
            </DialogHeader>
            <div className="grid gap-4 py-4">
              <div className="space-y-2">
                <Label>Policy Name</Label>
                <Input name="name" required defaultValue={editPolicy?.name} />
              </div>
              <div className="space-y-2">
                <Label>Description</Label>
                <Textarea name="description" defaultValue={editPolicy?.description || ""} />
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label>Location Category</Label>
                  <Select name="location" defaultValue={editPolicy?.location}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {LOCATIONS.map(loc => (
                        <SelectItem key={loc} value={loc}>{loc.replace(/_/g, ' ').toUpperCase()}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label>UniFi Policy Mapping</Label>
                  <Select name="unifiPolicyId" defaultValue={editPolicy?.unifiPolicyId || "none"}>
                    <SelectTrigger><SelectValue placeholder="Select UniFi Policy" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">(None)</SelectItem>
                      {unifiPolicies?.map(up => (
                        <SelectItem key={up.id} value={up.id}>{up.name}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
            </div>
            <DialogFooter>
              <Button type="submit" disabled={updateMutation.isPending}>Save Changes</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* ── Dedup Confirm ── */}
      <AlertDialog open={showDedupConfirm} onOpenChange={setShowDedupConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove duplicate policy assignments?</AlertDialogTitle>
            <AlertDialogDescription>
              This will scan every resident and remove any extra copies of the same policy assignment, keeping one per resident per policy. Affected residents will be marked pending re-sync so the change gets pushed to UniFi on the next sync.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={handleDedup} disabled={dedupMutation.isPending}>
              {dedupMutation.isPending ? "Removing…" : "Remove Duplicates"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* ── Delete Policy Alert ── */}
      <AlertDialog open={!!deleteId} onOpenChange={(open) => !open && setDeleteId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Policy?</AlertDialogTitle>
            <AlertDialogDescription>
              Are you sure? This will remove the policy. Residents assigned to this policy may lose physical access to these locations.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={handleDelete} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Layout>
  );
}
