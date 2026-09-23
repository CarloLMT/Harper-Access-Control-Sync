import { useState } from "react";
import { Layout } from "@/components/layout";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Sheet, SheetContent, SheetHeader, SheetTitle,
} from "@/components/ui/sheet";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from "@/components/ui/dialog";
import {
  Home, Search,
  Mail, Phone, MapPin, User, Calendar, Building2,
  CheckCircle2, XCircle, FileText, ExternalLink,
  Clock, ArrowUpDown,
} from "lucide-react";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";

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
  status: "pending_review" | "approved" | "rejected";
  leaseDocumentPath: string | null;
  leaseDocumentOriginalName: string | null;
  approvedAt: string | null;
  approvedBy: string | null;
  rejectedAt: string | null;
  rejectedReason: string | null;
  isLatest: boolean;
  leaseExpiresAt: string | null;
  createdAt: string;
}

type ExpiryStatus = "expired" | "expiring_soon" | "active" | null;

function getExpiryStatus(leaseExpiresAt: string | null): ExpiryStatus {
  if (!leaseExpiresAt) return null;
  const expires = new Date(leaseExpiresAt);
  const now = new Date();
  if (expires < now) return "expired";
  const thirtyDaysOut = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
  if (expires <= thirtyDaysOut) return "expiring_soon";
  return "active";
}

function ExpiryBadge({ leaseExpiresAt }: { leaseExpiresAt: string | null }) {
  const status = getExpiryStatus(leaseExpiresAt);
  if (!status || status === "active") return null;
  if (status === "expired") {
    return (
      <Badge variant="outline" className="bg-red-100 text-red-700 border-red-200 whitespace-nowrap">
        Expired
      </Badge>
    );
  }
  return (
    <Badge variant="outline" className="bg-amber-100 text-amber-700 border-amber-200 whitespace-nowrap">
      Expiring Soon
    </Badge>
  );
}

const QUERY_KEY = ["tenant-registrations"];

const STATUS_CONFIG = {
  pending_review: {
    label: "Pending Review",
    className: "bg-amber-100 text-amber-700 border-amber-200",
  },
  approved: {
    label: "Approved",
    className: "bg-green-100 text-green-700 border-green-200",
  },
  rejected: {
    label: "Rejected",
    className: "bg-red-100 text-red-700 border-red-200",
  },
} as const;

function StatusBadge({ status }: { status: TenantRegistration["status"] }) {
  const cfg = STATUS_CONFIG[status] ?? STATUS_CONFIG.pending_review;
  return (
    <Badge variant="outline" className={cfg.className}>
      {cfg.label}
    </Badge>
  );
}

type ExpiryFilterOption = "" | "expiring_soon" | "expired";

function useTenantRegistrations(search: string, expiryFilter: ExpiryFilterOption) {
  return useQuery<TenantRegistration[]>({
    queryKey: [...QUERY_KEY, search, expiryFilter],
    queryFn: async () => {
      const params = new URLSearchParams();
      if (search) params.set("search", search);
      if (expiryFilter) params.set("expiryFilter", expiryFilter);
      const qs = params.toString();
      const res = await fetch(qs ? `/api/tenants?${qs}` : "/api/tenants", { credentials: "include" });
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
      <TableCell>
        <div className="font-medium">{reg.firstName} {reg.lastName}</div>
        {!reg.isLatest && (
          <div className="text-xs text-muted-foreground/60 mt-0.5">Superseded</div>
        )}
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
      <TableCell>
        <div className="flex flex-wrap gap-1">
          <StatusBadge status={reg.status} />
          <ExpiryBadge leaseExpiresAt={reg.leaseExpiresAt} />
        </div>
      </TableCell>
      <TableCell className="text-xs text-muted-foreground whitespace-nowrap">
        {new Date(reg.createdAt).toLocaleDateString(undefined, {
          year: "numeric", month: "short", day: "numeric",
        })}
      </TableCell>
    </TableRow>
  );
}

function ApproveDialog({
  reg,
  onClose,
}: {
  reg: TenantRegistration;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [leaseStart, setLeaseStart] = useState(reg.leaseStart ?? "");
  const [leaseEnd, setLeaseEnd] = useState(reg.leaseEnd ?? "");
  const [err, setErr] = useState("");

  const mutation = useMutation({
    mutationFn: async () => {
      const res = await fetch(`/api/tenants/${reg.id}/approve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ leaseStart, leaseEnd }),
      });
      if (!res.ok) {
        const data = await res.json() as { error?: string };
        throw new Error(data.error ?? "Approval failed");
      }
      return res.json() as Promise<TenantRegistration>;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: QUERY_KEY });
      onClose();
    },
    onError: (e: Error) => setErr(e.message),
  });

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Approve Tenant Registration</DialogTitle>
        </DialogHeader>
        <div className="space-y-4 py-2">
          <p className="text-sm text-muted-foreground">
            Confirm the verified lease dates for{" "}
            <span className="font-medium text-foreground">{reg.firstName} {reg.lastName}</span>.
            The tenant will be granted access once the lease is active and a sync is triggered.
          </p>
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label htmlFor="approveLeaseStart">Lease Start Date <span className="text-destructive">*</span></Label>
              <Input
                id="approveLeaseStart"
                type="date"
                value={leaseStart}
                onChange={(e) => setLeaseStart(e.target.value)}
                className="h-9"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="approveLeaseEnd">Lease End Date <span className="text-destructive">*</span></Label>
              <Input
                id="approveLeaseEnd"
                type="date"
                value={leaseEnd}
                onChange={(e) => setLeaseEnd(e.target.value)}
                className="h-9"
              />
            </div>
          </div>
          {err && (
            <p className="text-sm text-destructive">{err}</p>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={mutation.isPending}>
            Cancel
          </Button>
          <Button
            onClick={() => mutation.mutate()}
            disabled={mutation.isPending || !leaseStart || !leaseEnd}
            className="bg-green-600 hover:bg-green-700 text-white"
          >
            {mutation.isPending ? "Approving…" : "Approve"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RejectDialog({
  reg,
  onClose,
}: {
  reg: TenantRegistration;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [reason, setReason] = useState("");
  const [err, setErr] = useState("");

  const mutation = useMutation({
    mutationFn: async () => {
      const res = await fetch(`/api/tenants/${reg.id}/reject`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ reason: reason.trim() || undefined }),
      });
      if (!res.ok) {
        const data = await res.json() as { error?: string };
        throw new Error(data.error ?? "Rejection failed");
      }
      return res.json() as Promise<TenantRegistration>;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: QUERY_KEY });
      onClose();
    },
    onError: (e: Error) => setErr(e.message),
  });

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Reject Tenant Registration</DialogTitle>
        </DialogHeader>
        <div className="space-y-4 py-2">
          <p className="text-sm text-muted-foreground">
            Reject the registration for{" "}
            <span className="font-medium text-foreground">{reg.firstName} {reg.lastName}</span>.
          </p>
          <div className="space-y-1.5">
            <Label htmlFor="rejectReason">Reason <span className="text-muted-foreground font-normal text-xs">(optional)</span></Label>
            <textarea
              id="rejectReason"
              placeholder="e.g. Unable to verify lease document…"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              rows={3}
              className="flex w-full rounded-md border border-input bg-background px-3 py-2 text-sm shadow-sm placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring resize-none"
            />
          </div>
          {err && (
            <p className="text-sm text-destructive">{err}</p>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={mutation.isPending}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            onClick={() => mutation.mutate()}
            disabled={mutation.isPending}
          >
            {mutation.isPending ? "Rejecting…" : "Reject"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function TenantDetail({
  reg,
  onApprove,
  onReject,
}: {
  reg: TenantRegistration;
  onApprove: () => void;
  onReject: () => void;
}) {
  return (
    <div className="flex flex-col h-full">
      <div className="flex-1 overflow-y-auto px-6 py-4 space-y-5">
        <div className="flex items-center justify-between">
          <StatusBadge status={reg.status} />
          <span className="text-xs text-muted-foreground flex items-center gap-1">
            <Calendar className="h-3.5 w-3.5" />
            Submitted {new Date(reg.createdAt).toLocaleDateString(undefined, {
              year: "numeric", month: "long", day: "numeric",
            })}
          </span>
        </div>

        {reg.status === "pending_review" && (
          <div className="flex gap-2">
            <Button
              size="sm"
              onClick={onApprove}
              className="flex-1 bg-green-600 hover:bg-green-700 text-white"
            >
              <CheckCircle2 className="h-4 w-4 mr-1.5" />
              Approve
            </Button>
            <Button
              size="sm"
              variant="destructive"
              onClick={onReject}
              className="flex-1"
            >
              <XCircle className="h-4 w-4 mr-1.5" />
              Reject
            </Button>
          </div>
        )}

        {reg.status === "approved" && (
          <div className="rounded-md bg-green-50 border border-green-200 px-4 py-3 text-sm text-green-700 space-y-1">
            <p className="font-medium flex items-center gap-1.5">
              <CheckCircle2 className="h-4 w-4" />
              Approved
            </p>
            {reg.approvedBy && (
              <p className="text-xs">By {reg.approvedBy}{reg.approvedAt ? ` on ${new Date(reg.approvedAt).toLocaleDateString()}` : ""}</p>
            )}
            <div className="flex gap-2 mt-2">
              <Button size="sm" variant="outline" onClick={onApprove} className="flex-1 text-xs h-7">
                Change Dates
              </Button>
              <Button size="sm" variant="outline" onClick={onReject} className="flex-1 text-xs h-7 text-destructive border-destructive/30 hover:bg-destructive/5">
                Revoke
              </Button>
            </div>
          </div>
        )}

        {reg.status === "rejected" && (
          <div className="rounded-md bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700 space-y-1">
            <p className="font-medium flex items-center gap-1.5">
              <XCircle className="h-4 w-4" />
              Rejected
            </p>
            {reg.rejectedAt && (
              <p className="text-xs">On {new Date(reg.rejectedAt).toLocaleDateString()}</p>
            )}
            {reg.rejectedReason && (
              <p className="text-xs mt-1 text-red-600">{reg.rejectedReason}</p>
            )}
            <Button size="sm" variant="outline" onClick={onApprove} className="mt-2 text-xs h-7 w-full text-green-700 border-green-300 hover:bg-green-50">
              <CheckCircle2 className="h-3.5 w-3.5 mr-1" />
              Approve Instead
            </Button>
          </div>
        )}

        {reg.leaseDocumentPath && (
          <div>
            <a
              href={`/api/tenants/${reg.id}/lease-document`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 text-sm text-primary hover:underline"
            >
              <FileText className="h-4 w-4" />
              View Lease Document
              <ExternalLink className="h-3 w-3" />
            </a>
            {reg.leaseDocumentOriginalName && (
              <p className="text-xs text-muted-foreground mt-0.5">{reg.leaseDocumentOriginalName}</p>
            )}
          </div>
        )}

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

        {(reg.leaseStart || reg.leaseEnd || reg.leaseExpiresAt) && (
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
                {reg.leaseExpiresAt && (
                  <div className="col-span-2">
                    <p className="text-xs text-muted-foreground">Access Expires</p>
                    <div className="flex items-center gap-2 mt-0.5">
                      <p className="font-medium">
                        {new Date(reg.leaseExpiresAt).toLocaleDateString(undefined, {
                          year: "numeric", month: "long", day: "numeric",
                        })}
                      </p>
                      <ExpiryBadge leaseExpiresAt={reg.leaseExpiresAt} />
                    </div>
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

type SortOption = "newest" | "expiry_asc" | "expiry_desc";

function sortRegistrations(rows: TenantRegistration[], sortBy: SortOption): TenantRegistration[] {
  const sorted = [...rows];
  if (sortBy === "expiry_asc") {
    sorted.sort((a, b) => {
      if (!a.leaseExpiresAt && !b.leaseExpiresAt) return 0;
      if (!a.leaseExpiresAt) return 1;
      if (!b.leaseExpiresAt) return -1;
      return new Date(a.leaseExpiresAt).getTime() - new Date(b.leaseExpiresAt).getTime();
    });
  } else if (sortBy === "expiry_desc") {
    sorted.sort((a, b) => {
      if (!a.leaseExpiresAt && !b.leaseExpiresAt) return 0;
      if (!a.leaseExpiresAt) return 1;
      if (!b.leaseExpiresAt) return -1;
      return new Date(b.leaseExpiresAt).getTime() - new Date(a.leaseExpiresAt).getTime();
    });
  }
  return sorted;
}

export default function TenantsPage() {
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [selected, setSelected] = useState<TenantRegistration | null>(null);
  const [approveTarget, setApproveTarget] = useState<TenantRegistration | null>(null);
  const [rejectTarget, setRejectTarget] = useState<TenantRegistration | null>(null);
  const [sortBy, setSortBy] = useState<SortOption>("newest");
  const [expiryFilter, setExpiryFilter] = useState<ExpiryFilterOption>("");

  const { data, isLoading } = useTenantRegistrations(debouncedSearch, expiryFilter);

  function handleSearch(v: string) {
    setSearch(v);
    clearTimeout((handleSearch as unknown as { timer?: ReturnType<typeof setTimeout> }).timer);
    (handleSearch as unknown as { timer?: ReturnType<typeof setTimeout> }).timer = setTimeout(
      () => setDebouncedSearch(v),
      300,
    );
  }

  const total = data?.length ?? 0;
  const pendingCount = data?.filter((r) => r.status === "pending_review").length ?? 0;
  const approvedCount = data?.filter((r) => r.status === "approved").length ?? 0;
  const rejectedCount = data?.filter((r) => r.status === "rejected").length ?? 0;
  const sortedData = data ? sortRegistrations(data, sortBy) : data;

  function openApprove(reg: TenantRegistration) {
    setApproveTarget(reg);
    setSelected(null);
  }

  function openReject(reg: TenantRegistration) {
    setRejectTarget(reg);
    setSelected(null);
  }

  return (
    <Layout>
      <div className="flex flex-col gap-6 p-4 sm:p-6">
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

        <div className="grid grid-cols-1 min-[420px]:grid-cols-2 sm:grid-cols-4 gap-4">
          <Card>
            <CardHeader className="pb-2">
              <CardDescription>Total</CardDescription>
              <CardTitle className="text-3xl">{isLoading ? "—" : total}</CardTitle>
            </CardHeader>
            <CardContent>
              <p className="text-xs text-muted-foreground">All registrations</p>
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="pb-2">
              <CardDescription>Pending Review</CardDescription>
              <CardTitle className="text-3xl text-amber-600">{isLoading ? "—" : pendingCount}</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="flex items-center gap-1 text-xs text-muted-foreground">
                <Clock className="h-3 w-3" />
                Awaiting approval
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="pb-2">
              <CardDescription>Approved</CardDescription>
              <CardTitle className="text-3xl text-green-600">{isLoading ? "—" : approvedCount}</CardTitle>
            </CardHeader>
            <CardContent>
              <p className="text-xs text-muted-foreground">Active tenants</p>
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="pb-2">
              <CardDescription>Rejected</CardDescription>
              <CardTitle className="text-3xl text-red-600">{isLoading ? "—" : rejectedCount}</CardTitle>
            </CardHeader>
            <CardContent>
              <p className="text-xs text-muted-foreground">Denied registrations</p>
            </CardContent>
          </Card>
        </div>

        <Card>
          <CardHeader className="pb-4">
            <div className="flex items-center gap-3 flex-wrap">
              <div className="relative w-full sm:flex-1 sm:max-w-sm">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                <Input
                  placeholder="Search by name, email, address…"
                  value={search}
                  onChange={(e) => handleSearch(e.target.value)}
                  className="pl-9 h-9"
                />
              </div>
              <div className="flex items-center gap-1.5 w-full sm:w-auto sm:shrink-0">
                <Select value={expiryFilter || "all"} onValueChange={(v) => setExpiryFilter(v === "all" ? "" : v as ExpiryFilterOption)}>
                  <SelectTrigger className="h-9 w-full sm:w-44 text-sm">
                    <SelectValue placeholder="All leases" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All leases</SelectItem>
                    <SelectItem value="expiring_soon">Expiring Soon</SelectItem>
                    <SelectItem value="expired">Expired</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="flex items-center gap-1.5 w-full sm:w-auto sm:shrink-0">
                <ArrowUpDown className="h-3.5 w-3.5 text-muted-foreground" />
                <Select value={sortBy} onValueChange={(v) => setSortBy(v as SortOption)}>
                  <SelectTrigger className="h-9 w-full sm:w-52 text-sm">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="newest">Newest first</SelectItem>
                    <SelectItem value="expiry_asc">Expiry: Soonest first</SelectItem>
                    <SelectItem value="expiry_desc">Expiry: Latest first</SelectItem>
                  </SelectContent>
                </Select>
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
                  <TableHead>Status</TableHead>
                  <TableHead>Submitted</TableHead>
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
                ) : !sortedData || sortedData.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={7} className="text-center text-muted-foreground py-10">
                      {debouncedSearch ? "No registrations match your search." : "No tenant registrations yet."}
                    </TableCell>
                  </TableRow>
                ) : (
                  sortedData.map((reg) => (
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
          {selected && (
            <TenantDetail
              reg={selected}
              onApprove={() => openApprove(selected)}
              onReject={() => openReject(selected)}
            />
          )}
        </SheetContent>
      </Sheet>

      {approveTarget && (
        <ApproveDialog
          reg={approveTarget}
          onClose={() => setApproveTarget(null)}
        />
      )}

      {rejectTarget && (
        <RejectDialog
          reg={rejectTarget}
          onClose={() => setRejectTarget(null)}
        />
      )}
    </Layout>
  );
}
