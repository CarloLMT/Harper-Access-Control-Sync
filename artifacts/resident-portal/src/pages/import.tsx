import { useState } from "react";
import { Layout } from "@/components/layout";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { useToast } from "@/hooks/use-toast";
import {
  useGetImportPreview,
  useImportResidents,
} from "@workspace/api-client-react";
import type { UnifiImportCandidate } from "@workspace/api-client-react";
import {
  Download,
  Loader2,
  RefreshCw,
  CheckCircle,
  AlertTriangle,
  Users,
  ChevronDown,
  ChevronUp,
} from "lucide-react";

interface SelectedUser {
  siteId: number;
  unifiUserId: string;
  firstName: string;
  lastName: string;
  email: string;
  unitNumber: string;
  address: string;
}

interface UserRowProps {
  user: UnifiImportCandidate;
  siteId: number;
  selected: boolean;
  onToggle: (user: UnifiImportCandidate, checked: boolean) => void;
  unitNumber: string;
  address: string;
  onUnitChange: (unifiUserId: string, val: string) => void;
  onAddressChange: (unifiUserId: string, val: string) => void;
}

function UserRow({ user, siteId: _siteId, selected, onToggle, unitNumber, address, onUnitChange, onAddressChange }: UserRowProps) {
  return (
    <div className={`flex items-start gap-3 py-3 border-b last:border-0 ${user.alreadyImported ? "opacity-50" : ""}`}>
      <Checkbox
        checked={selected}
        disabled={user.alreadyImported}
        onCheckedChange={(checked) => onToggle(user, !!checked)}
        className="mt-1 shrink-0"
      />
      <div className="flex-1 min-w-0 space-y-1.5">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="font-medium text-sm">{user.firstName} {user.lastName}</span>
          {user.email && <span className="text-xs text-muted-foreground">{user.email}</span>}
          {user.alreadyImported && <Badge variant="secondary" className="text-xs">Already imported</Badge>}
        </div>
        {selected && !user.alreadyImported && (
          <div className="flex gap-2 flex-wrap">
            <div className="flex-1 min-w-28">
              <Label className="text-xs text-muted-foreground mb-1 block">Unit #</Label>
              <Input
                value={unitNumber}
                onChange={(e) => onUnitChange(user.unifiUserId, e.target.value)}
                placeholder="e.g. 101"
                className="h-7 text-xs"
              />
            </div>
            <div className="flex-[2] min-w-40">
              <Label className="text-xs text-muted-foreground mb-1 block">Address</Label>
              <Input
                value={address}
                onChange={(e) => onAddressChange(user.unifiUserId, e.target.value)}
                placeholder="e.g. 123 Preserve Blvd"
                className="h-7 text-xs"
              />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export default function ImportPage() {
  const { toast } = useToast();
  const [expanded, setExpanded] = useState<Record<number, boolean>>({});
  const [selected, setSelected] = useState<Map<string, SelectedUser>>(new Map());
  const [unitNumbers, setUnitNumbers] = useState<Record<string, string>>({});
  const [addresses, setAddresses] = useState<Record<string, string>>({});
  const [result, setResult] = useState<{ imported: number; skipped: number; errors: string[] } | null>(null);

  const { data: sites, isLoading, error, refetch, isRefetching } = useGetImportPreview();
  const { mutate: doImport, isPending: isImporting } = useImportResidents({
    mutation: {
      onSuccess: (data) => {
        setResult(data);
        setSelected(new Map());
        void refetch();
        toast({
          title: `Import complete`,
          description: `${data.imported} imported, ${data.skipped} skipped${data.errors.length ? `, ${data.errors.length} errors` : ""}`,
        });
      },
      onError: (err) => {
        toast({ title: "Import failed", description: err.message, variant: "destructive" });
      },
    },
  });

  function toggleUser(siteId: number, user: UnifiImportCandidate, checked: boolean) {
    const key = `${siteId}:${user.unifiUserId}`;
    setSelected((prev) => {
      const next = new Map(prev);
      if (checked) {
        next.set(key, {
          siteId,
          unifiUserId: user.unifiUserId,
          firstName: user.firstName,
          lastName: user.lastName,
          email: user.email ?? "",
          unitNumber: unitNumbers[user.unifiUserId] ?? "",
          address: addresses[user.unifiUserId] ?? "",
        });
      } else {
        next.delete(key);
      }
      return next;
    });
  }

  function toggleAll(siteId: number, users: UnifiImportCandidate[], checked: boolean) {
    setSelected((prev) => {
      const next = new Map(prev);
      for (const u of users) {
        if (u.alreadyImported) continue;
        const key = `${siteId}:${u.unifiUserId}`;
        if (checked) {
          next.set(key, {
            siteId,
            unifiUserId: u.unifiUserId,
            firstName: u.firstName,
            lastName: u.lastName,
            email: u.email ?? "",
            unitNumber: unitNumbers[u.unifiUserId] ?? "",
            address: addresses[u.unifiUserId] ?? "",
          });
        } else {
          next.delete(key);
        }
      }
      return next;
    });
  }

  function handleImport() {
    const residents = [...selected.values()].map((s) => ({
      ...s,
      unitNumber: unitNumbers[s.unifiUserId] ?? s.unitNumber,
      address: addresses[s.unifiUserId] ?? s.address,
    }));

    const missing = residents.filter((r) => !r.unitNumber || !r.address);
    if (missing.length > 0) {
      toast({
        title: "Missing details",
        description: `Please fill in Unit # and Address for: ${missing.map((r) => `${r.firstName} ${r.lastName}`).join(", ")}`,
        variant: "destructive",
      });
      return;
    }

    doImport({ data: { residents } });
  }

  const totalSelected = selected.size;
  const totalImportable = sites?.reduce(
    (sum, s) => sum + s.users.filter((u) => !u.alreadyImported).length,
    0
  ) ?? 0;

  return (
    <Layout>
      <div className="max-w-3xl space-y-6">
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div>
            <h1 className="text-3xl font-bold tracking-tight">Import from UniFi</h1>
            <p className="text-muted-foreground mt-2">
              Pull existing UniFi users into ResiSync as residents. Once imported, ResiSync becomes the source of truth.
            </p>
          </div>
          <Button variant="outline" size="sm" className="gap-2" onClick={() => void refetch()} disabled={isRefetching}>
            {isRefetching ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />}
            Refresh
          </Button>
        </div>

        {result && (
          <Card className="border-green-200 bg-green-50 dark:bg-green-950/20 dark:border-green-900">
            <CardContent className="pt-4 pb-3">
              <div className="flex items-start gap-2 text-sm text-green-800 dark:text-green-300">
                <CheckCircle className="w-4 h-4 mt-0.5 shrink-0" />
                <div>
                  <p className="font-semibold">Import complete</p>
                  <p>{result.imported} resident{result.imported !== 1 ? "s" : ""} imported, {result.skipped} skipped.</p>
                  {result.errors.length > 0 && (
                    <ul className="mt-1 space-y-0.5 text-red-700 dark:text-red-400">
                      {result.errors.map((e, i) => <li key={i}>⚠ {e}</li>)}
                    </ul>
                  )}
                </div>
              </div>
            </CardContent>
          </Card>
        )}

        {isLoading ? (
          <Card>
            <CardContent className="flex items-center gap-3 py-8 text-muted-foreground">
              <Loader2 className="w-5 h-5 animate-spin" />
              Fetching users from all connected sites…
            </CardContent>
          </Card>
        ) : error ? (
          <Card className="border-red-200">
            <CardContent className="py-6 text-sm text-red-600">
              Failed to fetch import preview: {error.message}
            </CardContent>
          </Card>
        ) : (
          <>
            {sites?.map((site) => {
              const isExpanded = expanded[site.siteId] !== false;
              const importable = site.users.filter((u) => !u.alreadyImported);
              const alreadyDone = site.users.filter((u) => u.alreadyImported);
              const siteSelected = importable.filter((u) =>
                selected.has(`${site.siteId}:${u.unifiUserId}`)
              ).length;
              const allChecked = importable.length > 0 && siteSelected === importable.length;

              return (
                <Card key={site.siteId}>
                  <CardHeader className="pb-2">
                    <div className="flex items-center justify-between gap-3 flex-wrap">
                      <div>
                        <CardTitle className="flex items-center gap-2 text-base">
                          <Users className="w-4 h-4 text-primary" />
                          {site.siteName}
                          {site.error && (
                            <Badge variant="destructive" className="text-xs font-normal">Error</Badge>
                          )}
                        </CardTitle>
                        <CardDescription className="mt-0.5">
                          {site.error
                            ? site.error
                            : `${site.users.length} users — ${importable.length} ready to import, ${alreadyDone.length} already in ResiSync`}
                        </CardDescription>
                      </div>
                      <div className="flex items-center gap-2">
                        {importable.length > 0 && (
                          <Button
                            size="sm"
                            variant="outline"
                            className="text-xs h-7"
                            onClick={() => toggleAll(site.siteId, importable, !allChecked)}
                          >
                            {allChecked ? "Deselect all" : "Select all"}
                          </Button>
                        )}
                        <Button
                          size="icon"
                          variant="ghost"
                          className="h-7 w-7"
                          onClick={() => setExpanded((p) => ({ ...p, [site.siteId]: !isExpanded }))}
                        >
                          {isExpanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                        </Button>
                      </div>
                    </div>
                  </CardHeader>
                  {isExpanded && !site.error && site.users.length > 0 && (
                    <CardContent className="pt-0">
                      {site.users.map((user) => (
                        <UserRow
                          key={user.unifiUserId}
                          user={user}
                          siteId={site.siteId}
                          selected={selected.has(`${site.siteId}:${user.unifiUserId}`)}
                          onToggle={(u, checked) => toggleUser(site.siteId, u, checked)}
                          unitNumber={unitNumbers[user.unifiUserId] ?? ""}
                          address={addresses[user.unifiUserId] ?? ""}
                          onUnitChange={(id, val) => setUnitNumbers((p) => ({ ...p, [id]: val }))}
                          onAddressChange={(id, val) => setAddresses((p) => ({ ...p, [id]: val }))}
                        />
                      ))}
                    </CardContent>
                  )}
                  {isExpanded && !site.error && site.users.length === 0 && (
                    <CardContent className="pt-0 text-sm text-muted-foreground pb-4">
                      No users found on this site.
                    </CardContent>
                  )}
                </Card>
              );
            })}

            {/* Sticky import bar */}
            {totalSelected > 0 && (
              <div className="sticky bottom-4 z-10">
                <Card className="border-primary shadow-lg">
                  <CardContent className="py-3 flex items-center justify-between gap-4 flex-wrap">
                    <div className="text-sm font-medium">
                      {totalSelected} of {totalImportable} user{totalImportable !== 1 ? "s" : ""} selected
                    </div>
                    <Button onClick={handleImport} disabled={isImporting} className="gap-2">
                      {isImporting
                        ? <><Loader2 className="w-4 h-4 animate-spin" /> Importing…</>
                        : <><Download className="w-4 h-4" /> Import {totalSelected} resident{totalSelected !== 1 ? "s" : ""}</>
                      }
                    </Button>
                  </CardContent>
                </Card>
              </div>
            )}
          </>
        )}
      </div>
    </Layout>
  );
}
