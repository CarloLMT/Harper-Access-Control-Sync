import { useState, useEffect } from "react";
import { useLocation } from "wouter";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import {
  useCreateResident,
  useCreateCredential,
  useAssignAccessPolicy,
  useAddResidentToGroup,
  useCreateVehicle,
  useListAccessPolicies,
  useListGroups,
  getListResidentsQueryKey,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { Layout } from "@/components/layout";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { useToast } from "@/hooks/use-toast";
import { ChevronLeft, Plus, X, Key, CreditCard, Car, Shield, Users, RefreshCw } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import { ezTagToWiegand26Hex } from "@/lib/wiegand";

const formSchema = z.object({
  firstName: z.string().min(1, "First name is required"),
  lastName: z.string().min(1, "Last name is required"),
  email: z.string().email("Invalid email"),
  phone: z.string().optional(),
  address: z.string().optional(),
  role: z.enum(["resident", "staff", "vendor", "guest"]),
  notes: z.string().optional(),
  householdExceptionReason: z.string().optional(),
});

type FormValues = z.infer<typeof formSchema>;

interface CredentialEntry { type: "pin" | "nfc" | "mobile_app"; label: string; value: string }
interface VehicleEntry { licensePlate: string; make: string; model: string; color: string; state: string; rfidTag: string; tollTagNumber: string; nfcCard: string }

export default function NewResident() {
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const createResident = useCreateResident();
  const createCredential = useCreateCredential();
  const assignPolicy = useAssignAccessPolicy();
  const addToGroup = useAddResidentToGroup();
  const createVehicle = useCreateVehicle();

  const { data: allPolicies } = useListAccessPolicies();
  const { data: allGroups } = useListGroups();

  const [credentials, setCredentials] = useState<CredentialEntry[]>([]);
  const [selectedPolicyIds, setSelectedPolicyIds] = useState<number[]>([]);
  const [selectedGroupIds, setSelectedGroupIds] = useState<number[]>([]);
  const [vehicles, setVehicles] = useState<VehicleEntry[]>([]);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const [newCred, setNewCred] = useState<{ type: "pin" | "nfc" | "mobile_app"; label: string; value: string }>({
    type: "pin", label: "", value: "",
  });
  const [credError, setCredError] = useState<string | null>(null);

  const generatePin = () => {
    const pin = String(Math.floor(100000 + Math.random() * 900000));
    const duplicate = credentials.some((c) => c.type === "pin" && c.value === pin);
    if (!duplicate) {
      setCredentials((prev) => [...prev, { type: "pin", label: newCred.label, value: pin }]);
      setNewCred((p) => ({ ...p, label: "", value: "" }));
      setCredError(null);
    } else {
      setNewCred((p) => ({ ...p, value: pin }));
    }
  };

  const form = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      firstName: "", lastName: "", email: "", phone: "",
      address: "", role: "resident", notes: "", householdExceptionReason: "",
    },
  });

  const addCredential = () => {
    if (newCred.type === "mobile_app") {
      const duplicate = credentials.some((c) => c.type === "mobile_app");
      if (duplicate) {
        setCredError("A Mobile App credential is already in the list.");
        return;
      }
      setCredError(null);
      setCredentials((prev) => [...prev, { ...newCred, value: "" }]);
      setNewCred((p) => ({ ...p, label: "", value: "" }));
      return;
    }
    const val = newCred.value.trim();
    if (!val) return;
    if (newCred.type === "pin") {
      const duplicate = credentials.some((c) => c.type === "pin" && c.value === val);
      if (duplicate) {
        setCredError("That PIN is already in the list.");
        return;
      }
      if (!/^\d{4,8}$/.test(val)) {
        setCredError("PIN must be 4–8 digits.");
        return;
      }
    }
    if (newCred.type === "nfc") {
      if (!/^[0-9a-fA-F:]+$/.test(val)) {
        setCredError("NFC token must be hex characters only (e.g. 04:AB:CD:12:EF:34).");
        return;
      }
    }
    setCredError(null);
    setCredentials((prev) => [...prev, { ...newCred, value: val }]);
    setNewCred((p) => ({ ...p, label: "", value: "" }));
  };

  const removeCredential = (i: number) => setCredentials((prev) => prev.filter((_, idx) => idx !== i));

  const togglePolicy = (id: number) =>
    setSelectedPolicyIds((prev) => prev.includes(id) ? prev.filter((p) => p !== id) : [...prev, id]);

  const toggleGroup = (id: number) =>
    setSelectedGroupIds((prev) => prev.includes(id) ? prev.filter((g) => g !== id) : [...prev, id]);

  const emptyVehicle = (): VehicleEntry => ({
    licensePlate: "", make: "", model: "", color: "", state: "", rfidTag: "", tollTagNumber: "", nfcCard: "",
  });
  const addVehicle = () => setVehicles((prev) => [...prev, emptyVehicle()]);
  const removeVehicle = (i: number) => setVehicles((prev) => prev.filter((_, idx) => idx !== i));
  const updateVehicle = (i: number, field: keyof VehicleEntry, value: string) =>
    setVehicles((prev) => prev.map((v, idx) => (idx === i ? { ...v, [field]: value } : v)));

  const role = form.watch("role");

  // Auto-select "Residents Access" policies (all of them) when the form first loads
  useEffect(() => {
    if (!allPolicies || allPolicies.length === 0 || selectedPolicyIds.length > 0) return;
    const matching = allPolicies.filter((p) => /^residents access/i.test(p.name));
    const toSelect = matching.length > 0 ? matching : [allPolicies[0]];
    setSelectedPolicyIds(toSelect.map((p) => p.id));
  }, [allPolicies]);

  // Auto-select the group that matches the chosen role (e.g. "Residents" group for role=resident)
  useEffect(() => {
    if (!allGroups || allGroups.length === 0) return;
    const roleName = role?.toLowerCase() ?? "";
    // Prefer exact match on the role name (singular or plural), e.g. "resident" → "Residents"
    const match =
      allGroups.find((g) => g.name.toLowerCase() === roleName) ??
      allGroups.find((g) => g.name.toLowerCase() === roleName + "s");
    if (!match) return;
    setSelectedGroupIds((prev) => prev.includes(match.id) ? prev : [...prev, match.id]);
  }, [role, allGroups]);

  const onSubmit = async (values: FormValues) => {
    setIsSubmitting(true);
    try {
      const resident = await createResident.mutateAsync({
        data: {
          firstName: values.firstName,
          lastName: values.lastName,
          email: values.email || "",
          phone: values.phone || "",
          unitNumber: values.address || "",
          address: values.address || "",
          role: values.role,
          notes: values.notes || "",
          householdExceptionReason: values.householdExceptionReason?.trim() || undefined,
        },
      });

      const id = resident.id;
      const tasks: Promise<unknown>[] = [];

      for (const cred of credentials) {
        tasks.push(
          createCredential.mutateAsync({
            residentId: id,
            data: {
              type: cred.type,
              label: cred.label || undefined,
              pinValue: cred.type === "pin" ? cred.value : undefined,
              nfcToken: cred.type === "nfc" ? cred.value : undefined,
            },
          }),
        );
      }

      for (const policyId of selectedPolicyIds) {
        tasks.push(assignPolicy.mutateAsync({ id, data: { policyId } }));
      }

      for (const groupId of selectedGroupIds) {
        tasks.push(addToGroup.mutateAsync({ id, data: { groupId } }));
      }

      for (const v of vehicles) {
        if (!v.licensePlate.trim()) continue;
        tasks.push(
          createVehicle.mutateAsync({
            residentId: id,
            data: {
              licensePlate: v.licensePlate,
              make: v.make || "",
              model: v.model || "",
              color: v.color || "",
              state: v.state || "",
              rfidTag: v.rfidTag || "",
              tollTagNumber: v.tollTagNumber || "",
              nfcCard: v.nfcCard || "",
            },
          }),
        );
      }

      const results = await Promise.allSettled(tasks);
      const failed = results.filter((r) => r.status === "rejected").length;
      queryClient.invalidateQueries({ queryKey: getListResidentsQueryKey() });

      if (failed > 0) {
        toast({
          title: "Resident created with some issues",
          description: `${failed} item${failed > 1 ? "s" : ""} (credential, vehicle, or policy) couldn't be saved — check the detail page.`,
          variant: "destructive",
        });
      } else {
        toast({ title: "Resident created", description: `${values.firstName} ${values.lastName} has been added.` });
      }
      setLocation(`/residents/${id}`);
    } catch {
      toast({ title: "Failed to create resident", variant: "destructive" });
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Layout>
      <div className="max-w-3xl mx-auto space-y-6 pb-12">
        <div className="flex items-center gap-4">
          <Button variant="ghost" size="icon" onClick={() => setLocation("/residents")} data-testid="btn-back">
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <h1 className="text-3xl font-bold tracking-tight">Add New Resident</h1>
        </div>

        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-6">

            {/* ── Personal Information ── */}
            <Card>
              <CardHeader>
                <CardTitle>Personal Information</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <FormField control={form.control} name="firstName" render={({ field }) => (
                    <FormItem>
                      <FormLabel>First Name <span className="text-destructive">*</span></FormLabel>
                      <FormControl><Input placeholder="John" {...field} onChange={e => field.onChange(e.target.value.charAt(0).toUpperCase() + e.target.value.slice(1))} data-testid="input-firstname" /></FormControl>
                      <FormMessage />
                    </FormItem>
                  )} />
                  <FormField control={form.control} name="lastName" render={({ field }) => (
                    <FormItem>
                      <FormLabel>Last Name <span className="text-destructive">*</span></FormLabel>
                      <FormControl><Input placeholder="Doe" {...field} onChange={e => field.onChange(e.target.value.charAt(0).toUpperCase() + e.target.value.slice(1))} data-testid="input-lastname" /></FormControl>
                      <FormMessage />
                    </FormItem>
                  )} />
                  <FormField control={form.control} name="email" render={({ field }) => (
                    <FormItem>
                      <FormLabel>Email <span className="text-destructive ml-0.5">*</span></FormLabel>
                      <FormControl><Input type="email" placeholder="john@example.com" {...field} data-testid="input-email" /></FormControl>
                      <FormMessage />
                    </FormItem>
                  )} />
                  <FormField control={form.control} name="phone" render={({ field }) => (
                    <FormItem>
                      <FormLabel>Phone <span className="text-muted-foreground text-xs">(optional)</span></FormLabel>
                      <FormControl><Input placeholder="(555) 123-4567" {...field} data-testid="input-phone" /></FormControl>
                      <FormMessage />
                    </FormItem>
                  )} />
                  <FormField control={form.control} name="role" render={({ field }) => (
                    <FormItem>
                      <FormLabel>Role</FormLabel>
                      <Select onValueChange={field.onChange} defaultValue={field.value}>
                        <FormControl>
                          <SelectTrigger data-testid="select-role"><SelectValue /></SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          <SelectItem value="resident">Resident</SelectItem>
                          <SelectItem value="staff">Staff</SelectItem>
                          <SelectItem value="vendor">Vendor</SelectItem>
                          <SelectItem value="guest">Guest</SelectItem>
                        </SelectContent>
                      </Select>
                      <FormMessage />
                    </FormItem>
                  )} />
                  <FormField control={form.control} name="address" render={({ field }) => (
                    <FormItem className="md:col-span-2">
                      <FormLabel>Address <span className="text-muted-foreground text-xs">(optional)</span></FormLabel>
                      <FormControl><Input placeholder="123 Main St, Harpers Preserve" {...field} onChange={e => field.onChange(e.target.value.replace(/(?:^|\s)\S/g, c => c.toUpperCase()))} data-testid="input-address" /></FormControl>
                      <FormMessage />
                    </FormItem>
                  )} />
                {role === "resident" && (
                  <FormField control={form.control} name="householdExceptionReason" render={({ field }) => (
                    <FormItem>
                      <FormLabel>
                        Household exception reason <span className="text-muted-foreground text-xs">(only when needed)</span>
                      </FormLabel>
                      <FormControl>
                        <Textarea
                          {...field}
                          placeholder="Required only to intentionally allow a likely duplicate or more than two active residents at this address"
                        />
                      </FormControl>
                      <p className="text-xs text-muted-foreground">
                        This reason is recorded in the activity log. Leave it blank for normal households.
                      </p>
                      <FormMessage />
                    </FormItem>
                  )} />
                )}
                  <FormField control={form.control} name="notes" render={({ field }) => (
                    <FormItem className="md:col-span-2">
                      <FormLabel>Notes <span className="text-muted-foreground text-xs">(optional)</span></FormLabel>
                      <FormControl><Textarea placeholder="Any special requirements..." rows={3} {...field} data-testid="input-notes" /></FormControl>
                      <FormMessage />
                    </FormItem>
                  )} />
                </div>
              </CardContent>
            </Card>

            {/* ── Access Credentials ── */}
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2"><Key className="w-4 h-4" /> Access Credentials</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                {credentials.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {credentials.map((c, i) => (
                      <Badge key={i} variant="secondary" className="flex items-center gap-1.5 py-1 px-2.5">
                        {c.type === "pin" ? <Key className="w-3 h-3" /> : <CreditCard className="w-3 h-3" />}
                        <span className="capitalize">{c.type}</span>
                        {c.label && <span className="text-muted-foreground">· {c.label}</span>}
                        <button type="button" onClick={() => removeCredential(i)} className="ml-1 hover:text-destructive">
                          <X className="w-3 h-3" />
                        </button>
                      </Badge>
                    ))}
                  </div>
                )}
                <div className="grid grid-cols-1 sm:grid-cols-[1fr_1fr_1.5fr_auto] gap-3 items-end">
                  <div>
                    <Label className="text-xs mb-1.5 block">Type</Label>
                    <Select
                      value={newCred.type}
                      onValueChange={(v) => {
                        setNewCred((p) => ({ ...p, type: v as "pin" | "nfc" | "mobile_app", value: "" }));
                        setCredError(null);
                      }}
                    >
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="pin">PIN Code</SelectItem>
                        <SelectItem value="nfc">NFC Card / Fob</SelectItem>
                        <SelectItem value="mobile_app">Mobile App</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <Label className="text-xs mb-1.5 block">Label <span className="text-muted-foreground">(optional)</span></Label>
                    <Input
                      placeholder={newCred.type === "pin" ? "e.g. Main PIN" : "e.g. Front door fob"}
                      value={newCred.label}
                      onChange={(e) => setNewCred((p) => ({ ...p, label: e.target.value }))}
                    />
                  </div>
                  {newCred.type === "mobile_app" ? (
                    <div className="col-span-full">
                      <p className="text-xs text-amber-600 bg-amber-50 border border-amber-200 rounded px-3 py-2">
                        Mobile App credentials are tracked here for reference. The UniFi Endpoint app invite must be sent manually from the UniFi dashboard — it cannot be provisioned via the API on this firmware.
                      </p>
                    </div>
                  ) : (
                  <div>
                    <Label className="text-xs mb-1.5 block">
                      {newCred.type === "pin" ? "PIN Code (6 digits)" : "NFC Token (hex)"}
                    </Label>
                    <div className="flex gap-2">
                      <Input
                        placeholder={newCred.type === "pin" ? "e.g. 481729" : "e.g. 04:AB:CD:12:EF:34"}
                        value={newCred.value}
                        onChange={(e) => { setNewCred((p) => ({ ...p, value: e.target.value })); setCredError(null); }}
                        className={credError ? "border-destructive" : ""}
                      />
                      {newCred.type === "pin" && (
                        <Button type="button" variant="outline" size="icon" onClick={generatePin} title="Auto-generate PIN">
                          <RefreshCw className="w-3.5 h-3.5" />
                        </Button>
                      )}
                    </div>
                    {credError && <p className="text-xs text-destructive mt-1">{credError}</p>}
                  </div>
                  )}
                  <Button type="button" variant="outline" onClick={addCredential} className="gap-1.5">
                    <Plus className="w-4 h-4" /> Add
                  </Button>
                </div>
              </CardContent>
            </Card>

            {/* ── Access Policies ── */}
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2"><Shield className="w-4 h-4" /> Access Policies</CardTitle>
              </CardHeader>
              <CardContent>
                {(allPolicies?.filter((p) => p.unifiPolicyId) ?? []).length === 0 ? (
                  <p className="text-sm text-muted-foreground">No UniFi access policies synced yet.</p>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {(allPolicies?.filter((p) => p.unifiPolicyId) ?? []).map((policy) => (
                      <label
                        key={policy.id}
                        className={`flex items-center gap-3 border rounded-lg px-3 py-2.5 cursor-pointer transition-colors ${
                          selectedPolicyIds.includes(policy.id)
                            ? "border-primary bg-primary/5"
                            : "border-border hover:bg-muted/40"
                        }`}
                      >
                        <Checkbox
                          checked={selectedPolicyIds.includes(policy.id)}
                          onCheckedChange={() => togglePolicy(policy.id)}
                        />
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-medium truncate">{policy.name}</p>
                          {policy.description && (
                            <p className="text-xs text-muted-foreground truncate">{policy.description}</p>
                          )}
                        </div>
                      </label>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>

            {/* ── Groups ── */}
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2"><Users className="w-4 h-4" /> Groups</CardTitle>
              </CardHeader>
              <CardContent>
                {!allGroups || allGroups.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No groups configured yet.</p>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {allGroups.map((group) => {
                      const selected = selectedGroupIds.includes(group.id);
                      return (
                        <button
                          key={group.id}
                          type="button"
                          onClick={() => toggleGroup(group.id)}
                          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border text-sm transition-colors ${
                            selected
                              ? "border-primary bg-primary text-primary-foreground"
                              : "border-border hover:bg-muted/60"
                          }`}
                        >
                          <Users className="w-3.5 h-3.5" />
                          {group.name}
                        </button>
                      );
                    })}
                  </div>
                )}
              </CardContent>
            </Card>

            {/* ── Vehicles ── */}
            <Card>
              <CardHeader>
                <div className="flex items-center justify-between">
                  <CardTitle className="flex items-center gap-2"><Car className="w-4 h-4" /> Vehicles</CardTitle>
                  <Button type="button" variant="outline" size="sm" onClick={addVehicle} className="gap-1.5">
                    <Plus className="w-3.5 h-3.5" /> Add Vehicle
                  </Button>
                </div>
              </CardHeader>
              {vehicles.length > 0 && (
                <CardContent className="space-y-4">
                  {vehicles.map((v, i) => (
                    <div key={i} className="border rounded-lg p-4 space-y-3">
                      <div className="flex items-center justify-between">
                        <span className="text-sm font-medium text-muted-foreground">Vehicle {i + 1}</span>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => removeVehicle(i)}
                          className="h-7 px-2 text-muted-foreground hover:text-destructive"
                        >
                          <X className="w-3.5 h-3.5 mr-1" /> Remove
                        </Button>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <Label className="text-xs mb-1.5 block">License Plate <span className="text-destructive">*</span></Label>
                          <Input
                            placeholder="ABC1234"
                            value={v.licensePlate}
                            className="uppercase"
                            onChange={(e) => updateVehicle(i, "licensePlate", e.target.value.replace(/[\s-]+/g, "").toUpperCase())}
                          />
                        </div>
                        <div>
                          <Label className="text-xs mb-1.5 block">State</Label>
                          <Input
                            placeholder="TX"
                            value={v.state}
                            onChange={(e) => updateVehicle(i, "state", e.target.value)}
                          />
                        </div>
                        <div>
                          <Label className="text-xs mb-1.5 block">Make</Label>
                          <Input
                            placeholder="Toyota"
                            value={v.make}
                            onChange={(e) => updateVehicle(i, "make", e.target.value.toUpperCase())}
                          />
                        </div>
                        <div>
                          <Label className="text-xs mb-1.5 block">Model</Label>
                          <Input
                            placeholder="Camry"
                            value={v.model}
                            onChange={(e) => updateVehicle(i, "model", e.target.value.toUpperCase())}
                          />
                        </div>
                        <div>
                          <Label className="text-xs mb-1.5 block">Color</Label>
                          <Input
                            placeholder="Silver"
                            value={v.color}
                            onChange={(e) => updateVehicle(i, "color", e.target.value)}
                          />
                        </div>
                        <div>
                          <Label className="text-xs mb-1.5 block">Toll Tag / EZ-Tag #</Label>
                          <Input
                            placeholder="e.g. HCTR11342201"
                            value={v.rfidTag}
                            onChange={(e) => updateVehicle(i, "rfidTag", e.target.value.toUpperCase())}
                          />
                          {(() => {
                            const hex = ezTagToWiegand26Hex(v.rfidTag);
                            return hex ? (
                              <p className="mt-1 text-xs text-muted-foreground font-mono">
                                Wiegand&nbsp;26-bit: <span className="text-foreground font-semibold">{hex}</span>
                              </p>
                            ) : null;
                          })()}
                        </div>
                        <div>
                          <Label className="text-xs mb-1.5 block">NFC Card #</Label>
                          <Input
                            placeholder="e.g. 0123456789"
                            value={v.nfcCard}
                            onChange={(e) => updateVehicle(i, "nfcCard", e.target.value)}
                          />
                        </div>
                      </div>
                    </div>
                  ))}
                </CardContent>
              )}
            </Card>

            {/* ── Actions ── */}
            <div className="flex justify-end gap-3">
              <Button
                type="button"
                variant="outline"
                onClick={() => setLocation("/residents")}
                data-testid="btn-cancel"
                disabled={isSubmitting}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={isSubmitting} data-testid="btn-submit">
                {isSubmitting ? "Creating…" : "Create Resident"}
              </Button>
            </div>

          </form>
        </Form>
      </div>
    </Layout>
  );
}
