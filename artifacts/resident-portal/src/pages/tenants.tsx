import { useState } from "react";
import { Layout } from "@/components/layout";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Sheet, SheetContent, SheetHeader, SheetTitle,
} from "@/components/ui/sheet";
import {
  Home, Search,
  Mail, Phone, MapPin, User, Calendar, Building2,
} from "lucide-react";
import { useQuery } from "@tanstack/react-query";

interface TenantRegistration {
  id: number;
  residentId: number;
  firstName: string;
  lastName: string;
  address: string;
  propertyAddress: string | null;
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
        ? `/api/tenants?search=${encodeURIComponent(search)}`
        : "/api/tenants";
      const res = await fetch(url, { credentials: "include" });
      if (!res.ok) throw new Error("Failed to load tenant registrations");
      return res.json() as Promise<TenantRegistration[]>;
    },
  });
}

function TenantRow({
  reg,
  onSelect,
}: {
  reg: TenantRegistration;
  onSelect: (r: TenantRegistration) => void;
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
      <TableCell className="text-sm text-muted-foreground">
        {reg.propertyAddress ?? reg.address}
      </TableCell>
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
            <div className="flex items-start gap-2 text-sm">
              <MapPin className="h-4 w-4 text-muted-foreground shrink-0 mt-0.5" />
              <div>
                <p>{reg.address}</p>
                {reg.propertyAddress && reg.propertyAddress !== reg.address && (
                  <p className="text-muted-foreground text-xs mt-0.5">
                    Rented property: {reg.propertyAddress}
                  </p>
                )}
              </div>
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
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [selected, setSelected] = useState<TenantRegistration | null>(null);

  const { data, isLoading } = useTenantRegistrations(debouncedSearch);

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
                  <TableHead>Property Address</TableHead>
                  <TableHead>Landlord</TableHead>
                  <TableHead>Lease</TableHead>
                  <TableHead>Submitted</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {isLoading ? (
                  Array.from({ length: 5 }).map((_, i) => (
                    <TableRow key={i}>
                      {Array.from({ length: 6 }).map((__, j) => (
                        <TableCell key={j}><Skeleton className="h-4 w-full" /></TableCell>
                      ))}
                    </TableRow>
                  ))
                ) : !data || data.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={6} className="text-center text-muted-foreground py-10">
                      {debouncedSearch ? "No registrations match your search." : "No tenant registrations yet."}
                    </TableCell>
                  </TableRow>
                ) : (
                  data.map((reg) => (
                    <TenantRow
                      key={reg.id}
                      reg={reg}
                      onSelect={setSelected}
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
        </SheetContent>
      </Sheet>
    </Layout>
  );
}
