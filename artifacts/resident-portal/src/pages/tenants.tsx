import { useState } from "react";
import { Layout } from "@/components/layout";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Sheet, SheetContent, SheetHeader, SheetTitle,
} from "@/components/ui/sheet";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Home, Search, MoreHorizontal, Trash2,
  Mail, Phone, MapPin, User, Calendar, Building2,
} from "lucide-react";
import { useQuery, useQueryClient, useMutation } from "@tanstack/react-query";
import { useToast } from "@/hooks/use-toast";

interface TenantRegistration {
  id: number;
  residentId: number;
  firstName: string;
  lastName: string;
  address: string;
  email: string;
  phone: string;
  landlordName: string | null;
  landlordPhone: string | null;
  landlordEmail: string | null;
  leaseStart: string | null;
  leaseEnd: string | null;
  notes: string | null;
  createdAt: string;
}

const QUERY_KEY = ["tenant-registrations"];

function useTenantRegistrations(search: string) {
  return useQuery<TenantRegistration[]>({
    queryKey: [...QUERY_KEY, search],
    queryFn: async () => {
      const url = search
        ? `/api/auth/tenant-registrations?search=${encodeURIComponent(search)}`
        : "/api/auth/tenant-registrations";
      const res = await fetch(url, { credentials: "include" });
      if (!res.ok) throw new Error("Failed to load tenant registrations");
      return res.json() as Promise<TenantRegistration[]>;
    },
  });
}

function TenantRow({
  reg,
  onSelect,
  onDelete,
}: {
  reg: TenantRegistration;
  onSelect: (r: TenantRegistration) => void;
  onDelete: (id: number) => void;
}) {
  return (
    <TableRow
      className="hover:bg-muted/50 cursor-pointer"
      onClick={() => onSelect(reg)}
    >
      <TableCell className="font-medium">
        {reg.firstName} {reg.lastName}
      </TableCell>
      <TableCell className="text-sm">{reg.email}</TableCell>
      <TableCell className="text-sm text-muted-foreground">{reg.address}</TableCell>
      <TableCell className="text-sm text-muted-foreground">
        {reg.landlordName ?? <span className="text-muted-foreground/50">—</span>}
      </TableCell>
      <TableCell className="text-sm text-muted-foreground whitespace-nowrap">
        {reg.leaseStart && reg.leaseEnd
          ? `${reg.leaseStart} – ${reg.leaseEnd}`
          : reg.leaseStart || reg.leaseEnd || <span className="text-muted-foreground/50">—</span>}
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

function TenantDetail({ reg }: { reg: TenantRegistration }) {
  return (
    <div className="flex flex-col h-full">
      <div className="flex-1 overflow-y-auto px-6 py-4 space-y-5">
        <div className="flex items-center justify-between">
          <Badge variant="outline" className="bg-amber-100 text-amber-700 border-amber-200">
            Tenant
          </Badge>
          <span className="text-xs text-muted-foreground flex items-center gap-1">
            <Calendar className="h-3.5 w-3.5" />
            Submitted {new Date(reg.createdAt).toLocaleDateString(undefined, {
              year: "numeric", month: "long", day: "numeric",
            })}
          </span>
        </div>

        <Separator />

        <div className="space-y-3">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Tenant</p>
          <div className="space-y-2">
            <div className="flex items-center gap-2 text-sm">
              <User className="h-4 w-4 text-muted-foreground shrink-0" />
              <span className="font-medium">{reg.firstName} {reg.lastName}</span>
            </div>
            <div className="flex items-center gap-2 text-sm">
              <Mail className="h-4 w-4 text-muted-foreground shrink-0" />
              <span>{reg.email}</span>
            </div>
            <div className="flex items-center gap-2 text-sm">
              <Phone className="h-4 w-4 text-muted-foreground shrink-0" />
              <span>{reg.phone}</span>
            </div>
            <div className="flex items-center gap-2 text-sm">
              <MapPin className="h-4 w-4 text-muted-foreground shrink-0" />
              <span>{reg.address}</span>
            </div>
          </div>
        </div>

        {(reg.landlordName || reg.landlordPhone || reg.landlordEmail) && (
          <>
            <Separator />
            <div className="space-y-3">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Landlord</p>
              <div className="space-y-2">
                {reg.landlordName && (
                  <div className="flex items-center gap-2 text-sm">
                    <Building2 className="h-4 w-4 text-muted-foreground shrink-0" />
                    <span className="font-medium">{reg.landlordName}</span>
                  </div>
                )}
                {reg.landlordPhone && (
                  <div className="flex items-center gap-2 text-sm">
                    <Phone className="h-4 w-4 text-muted-foreground shrink-0" />
                    <span>{reg.landlordPhone}</span>
                  </div>
                )}
                {reg.landlordEmail && (
                  <div className="flex items-center gap-2 text-sm">
                    <Mail className="h-4 w-4 text-muted-foreground shrink-0" />
                    <span>{reg.landlordEmail}</span>
                  </div>
                )}
              </div>
            </div>
          </>
        )}

        {(reg.leaseStart || reg.leaseEnd) && (
          <>
            <Separator />
            <div className="space-y-3">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Lease</p>
              <div className="grid grid-cols-2 gap-4 text-sm">
                {reg.leaseStart && (
                  <div>
                    <p className="text-xs text-muted-foreground">Start Date</p>
                    <p className="font-medium">{reg.leaseStart}</p>
                  </div>
                )}
                {reg.leaseEnd && (
                  <div>
                    <p className="text-xs text-muted-foreground">End Date</p>
                    <p className="font-medium">{reg.leaseEnd}</p>
                  </div>
                )}
              </div>
            </div>
          </>
        )}

        {reg.notes && (
          <>
            <Separator />
            <div className="space-y-2">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Notes</p>
              <p className="text-sm text-muted-foreground whitespace-pre-wrap">{reg.notes}</p>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

export default function TenantsPage() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [selected, setSelected] = useState<TenantRegistration | null>(null);
  const [deleteId, setDeleteId] = useState<number | null>(null);

  const { data, isLoading } = useTenantRegistrations(debouncedSearch);

  const deleteMutation = useMutation({
    mutationFn: async (id: number) => {
      const res = await fetch(`/api/auth/tenant-registrations/${id}`, {
        method: "DELETE",
        credentials: "include",
      });
      if (!res.ok && res.status !== 204) throw new Error("Delete failed");
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: QUERY_KEY });
      setSelected(null);
      setDeleteId(null);
      toast({ title: "Tenant registration deleted" });
    },
    onError: () => {
      toast({ title: "Failed to delete registration", variant: "destructive" });
    },
  });

  function handleSearch(v: string) {
    setSearch(v);
    clearTimeout((handleSearch as unknown as { timer?: ReturnType<typeof setTimeout> }).timer);
    (handleSearch as unknown as { timer?: ReturnType<typeof setTimeout> }).timer = setTimeout(
      () => setDebouncedSearch(v),
      300,
    );
  }

  const total = data?.length ?? 0;

  return (
    <Layout>
      <div className="flex flex-col gap-6 p-6">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
              <Home className="h-6 w-6" />
              Tenant Registrations
            </h1>
            <p className="text-muted-foreground text-sm mt-1">
              Community members who registered as tenants (renters).
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <Card>
            <CardHeader className="pb-2">
              <CardDescription>Total Tenants</CardDescription>
              <CardTitle className="text-3xl">{isLoading ? "—" : total}</CardTitle>
            </CardHeader>
            <CardContent>
              <p className="text-xs text-muted-foreground">All submitted tenant registrations</p>
            </CardContent>
          </Card>
        </div>

        <Card>
          <CardHeader className="pb-4">
            <div className="flex items-center gap-3">
              <div className="relative flex-1 max-w-sm">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                <Input
                  placeholder="Search by name, email, address…"
                  value={search}
                  onChange={(e) => handleSearch(e.target.value)}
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
                  <TableHead>Landlord</TableHead>
                  <TableHead>Lease</TableHead>
                  <TableHead>Submitted</TableHead>
                  <TableHead className="w-12" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {isLoading ? (
                  Array.from({ length: 5 }).map((_, i) => (
                    <TableRow key={i}>
                      {Array.from({ length: 7 }).map((__, j) => (
                        <TableCell key={j}><Skeleton className="h-4 w-full" /></TableCell>
                      ))}
                    </TableRow>
                  ))
                ) : !data || data.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={7} className="text-center text-muted-foreground py-10">
                      {debouncedSearch ? "No registrations match your search." : "No tenant registrations yet."}
                    </TableCell>
                  </TableRow>
                ) : (
                  data.map((reg) => (
                    <TenantRow
                      key={reg.id}
                      reg={reg}
                      onSelect={setSelected}
                      onDelete={setDeleteId}
                    />
                  ))
                )}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      </div>

      <Sheet open={!!selected} onOpenChange={(open) => { if (!open) setSelected(null); }}>
        <SheetContent className="w-full sm:max-w-md p-0 flex flex-col">
          <SheetHeader className="px-6 py-4 border-b">
            <SheetTitle>
              {selected ? `${selected.firstName} ${selected.lastName}` : "Tenant Detail"}
            </SheetTitle>
          </SheetHeader>
          {selected && <TenantDetail reg={selected} />}
          {selected && (
            <div className="px-6 py-4 border-t flex justify-end">
              <Button
                variant="destructive"
                size="sm"
                onClick={() => setDeleteId(selected.id)}
              >
                <Trash2 className="h-4 w-4 mr-2" />
                Delete Registration
              </Button>
            </div>
          )}
        </SheetContent>
      </Sheet>

      <AlertDialog open={deleteId !== null} onOpenChange={(open) => { if (!open) setDeleteId(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Tenant Registration</AlertDialogTitle>
            <AlertDialogDescription>
              This will permanently delete this tenant registration. The associated resident record will remain. This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => { if (deleteId !== null) deleteMutation.mutate(deleteId); }}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Layout>
  );
}
