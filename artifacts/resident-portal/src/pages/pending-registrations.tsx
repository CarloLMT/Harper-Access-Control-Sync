import { useState } from "react";
import { Link, useLocation } from "wouter";
import {
  useListResidents,
  useDeleteResident,
  getListResidentsQueryKey,
  getGetDashboardStatsQueryKey,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { Layout } from "@/components/layout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useToast } from "@/hooks/use-toast";
import { Search, ClipboardCheck, MoreHorizontal, Trash2, ChevronLeft, ChevronRight, Info } from "lucide-react";

const PAGE_SIZES = ["25", "50", "100", "all"] as const;

function syncStatusBadge(status: string) {
  return status === "error"
    ? <Badge variant="destructive">Error</Badge>
    : <Badge className="bg-yellow-100 text-yellow-800 border-yellow-300">Pending</Badge>;
}

function roleBadge(role: string) {
  const map: Record<string, string> = {
    resident: "bg-blue-100 text-blue-800 border-blue-200",
    staff: "bg-purple-100 text-purple-800 border-purple-200",
    vendor: "bg-orange-100 text-orange-800 border-orange-200",
    guest: "bg-gray-100 text-gray-700 border-gray-200",
  };
  return (
    <Badge className={map[role] ?? "bg-gray-100 text-gray-700 border-gray-200"}>
      {role.charAt(0).toUpperCase() + role.slice(1)}
    </Badge>
  );
}

export default function PendingRegistrations() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [, navigate] = useLocation();

  const [search, setSearch] = useState("");
  const [role, setRole] = useState("all");
  const [deleteId, setDeleteId] = useState<number | null>(null);
  const [pageSize, setPageSize] = useState<string>("25");
  const [currentPage, setCurrentPage] = useState(1);

  const listParams = {
    residentGroup: "pending_registrations" as const,
    search: search || undefined,
    role: role !== "all" ? (role as "resident" | "staff" | "vendor" | "guest") : undefined,
  };
  const { data: residents, isLoading, isError, refetch } = useListResidents(listParams, {
    query: { queryKey: getListResidentsQueryKey(listParams), refetchInterval: 15_000, refetchOnMount: "always" },
  });

  const deleteMutation = useDeleteResident();

  const handleDelete = async () => {
    if (!deleteId) return;
    try {
      await deleteMutation.mutateAsync({ id: deleteId });
      queryClient.invalidateQueries({ queryKey: getListResidentsQueryKey() });
      queryClient.invalidateQueries({ queryKey: getGetDashboardStatsQueryKey() });
      toast({ title: "Registration deleted" });
    } catch {
      toast({ title: "Failed to delete registration", variant: "destructive" });
    } finally {
      setDeleteId(null);
    }
  };

  // Membership is authoritative on the server, shared with dashboard/detail.
  // Newest registrations first; missing dates sink to the bottom.
  const pendingResidents = [...(residents ?? [])].sort((a, b) => {
    const ta = a.createdAt ? new Date(a.createdAt).getTime() : -Infinity;
    const tb = b.createdAt ? new Date(b.createdAt).getTime() : -Infinity;
    if (tb !== ta) return tb > ta ? 1 : -1;
    return b.id - a.id;
  });
  const total = pendingResidents.length;
  const pageSizeNum = pageSize === "all" ? Math.max(total, 1) : parseInt(pageSize, 10);
  const totalPages = Math.max(1, Math.ceil(total / pageSizeNum));
  const safePage = Math.min(currentPage, totalPages);
  const pageStart = total === 0 ? 0 : (safePage - 1) * pageSizeNum + 1;
  const pageEnd = Math.min(safePage * pageSizeNum, total);
  const paginatedResidents = pendingResidents.slice((safePage - 1) * pageSizeNum, safePage * pageSizeNum);

  return (
    <Layout>
      <div className="space-y-6 max-w-7xl mx-auto">
        {/* Header */}
        <div className="flex items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
              <ClipboardCheck className="h-6 w-6 text-amber-600" />
              Tenant & Resident Pending Registrations
            </h1>
            <p className="text-muted-foreground mt-1">
              Residents who self-registered via the access form and are awaiting staff review.
            </p>
          </div>
          {!isLoading && !isError && total > 0 && (
            <Badge className="bg-amber-100 text-amber-800 border-amber-300 text-sm px-3 py-1 shrink-0">
              {total} awaiting review
            </Badge>
          )}
        </div>

        {/* Info banner */}
        <div className="flex items-start gap-3 rounded-lg border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-800">
          <Info className="h-4 w-4 mt-0.5 shrink-0 text-blue-600" />
          <span>
            These residents <strong>will not be synced to UniFi</strong> automatically. Open each record to review their
            details, assign credentials and access policies, then click <strong>Sync to UniFi</strong> to activate their
            access. Once a site sync succeeds, the resident leaves this queue.
            Remaining console errors are shown under <Link href="/residents" className="underline font-medium">Residents</Link>.
          </span>
        </div>

        {/* Filters */}
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative flex-1 min-w-[200px] max-w-sm">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              placeholder="Search by name, email, or unit…"
              className="pl-9"
              value={search}
              onChange={(e) => { setSearch(e.target.value); setCurrentPage(1); }}
            />
          </div>

          <Select value={role} onValueChange={(v) => { setRole(v); setCurrentPage(1); }}>
            <SelectTrigger className="w-36">
              <SelectValue placeholder="All Roles" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Roles</SelectItem>
              <SelectItem value="resident">Resident</SelectItem>
              <SelectItem value="staff">Staff</SelectItem>
              <SelectItem value="vendor">Vendor</SelectItem>
              <SelectItem value="guest">Guest</SelectItem>
            </SelectContent>
          </Select>

          <div className="ml-auto flex items-center gap-1.5">
            <span className="text-sm text-muted-foreground">Show:</span>
            {PAGE_SIZES.map((s) => (
              <Button
                key={s}
                size="sm"
                variant={pageSize === s ? "default" : "outline"}
                className="h-8 min-w-[2.5rem] px-2 text-xs"
                onClick={() => { setPageSize(s); setCurrentPage(1); }}
              >
                {s === "all" ? "All" : s}
              </Button>
            ))}
          </div>
        </div>

        {/* Table */}
        <div className="bg-card border rounded-lg overflow-hidden">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Unit</TableHead>
                <TableHead>Role</TableHead>
                <TableHead>Contact</TableHead>
                <TableHead>Registration Status</TableHead>
                <TableHead>Registered</TableHead>
                <TableHead className="w-[52px]"></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isError ? (
                <TableRow>
                  <TableCell colSpan={7} className="h-28 text-center text-destructive">
                    Could not load pending registrations.{" "}
                    <Button variant="outline" size="sm" onClick={() => refetch()}>Retry</Button>
                  </TableCell>
                </TableRow>
              ) : isLoading ? (
                Array.from({ length: 5 }).map((_, i) => (
                  <TableRow key={i}>
                    {Array.from({ length: 7 }).map((_, j) => (
                      <TableCell key={j}><Skeleton className="h-5 w-24" /></TableCell>
                    ))}
                  </TableRow>
                ))
              ) : paginatedResidents?.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={7} className="h-28 text-center text-muted-foreground">
                    {search || role !== "all"
                      ? "No registrations match your filters."
                      : "No pending registrations — all clear!"}
                  </TableCell>
                </TableRow>
              ) : (
                paginatedResidents?.map((r) => (
                  <TableRow
                    key={r.id}
                    className="hover:bg-muted/40 cursor-pointer"
                    onClick={() => navigate(`/residents/${r.id}?from=pending-registrations`)}
                  >
                    <TableCell>
                      <div className="flex items-center gap-2">
                        <span className="font-medium">{r.firstName} {r.lastName}</span>
                        {r.residentType === "tenant" && (
                          <Badge variant="outline" className="text-xs border-blue-300 text-blue-700 bg-blue-50">
                            Tenant
                          </Badge>
                        )}
                      </div>
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {r.unitNumber || <span className="italic text-muted-foreground/60">—</span>}
                    </TableCell>
                    <TableCell>{roleBadge(r.role)}</TableCell>
                    <TableCell className="text-sm text-muted-foreground">
                      <div>{r.email || "—"}</div>
                      {r.phone && <div className="text-xs">{r.phone}</div>}
                    </TableCell>
                    <TableCell>{syncStatusBadge(r.syncStatus)}</TableCell>
                    <TableCell className="text-sm text-muted-foreground">
                      {r.createdAt
                        ? new Date(r.createdAt).toLocaleDateString()
                        : "—"}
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
                            className="text-destructive focus:text-destructive gap-2"
                            onClick={() => setDeleteId(r.id)}
                          >
                            <Trash2 className="h-4 w-4" />
                            Delete
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>

        {/* Pagination */}
        {total > 0 && (
          <div className="flex items-center justify-between text-sm text-muted-foreground">
            <span>
              {pageSize === "all"
                ? `Showing all ${total}`
                : `${pageStart}–${pageEnd} of ${total}`}
            </span>
            {pageSize !== "all" && (
              <div className="flex items-center gap-1.5">
                <Button
                  variant="outline"
                  size="sm"
                  className="h-8 px-2"
                  disabled={safePage <= 1}
                  onClick={() => setCurrentPage((p) => p - 1)}
                >
                  <ChevronLeft className="h-4 w-4" />
                  Prev
                </Button>
                <span className="px-2">
                  Page {safePage} of {totalPages}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-8 px-2"
                  disabled={safePage >= totalPages}
                  onClick={() => setCurrentPage((p) => p + 1)}
                >
                  Next
                  <ChevronRight className="h-4 w-4" />
                </Button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Delete confirm */}
      <AlertDialog open={deleteId !== null} onOpenChange={(open) => { if (!open) setDeleteId(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this registration?</AlertDialogTitle>
            <AlertDialogDescription>
              This will permanently remove the self-registration record. This cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => void handleDelete()}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Layout>
  );
}
