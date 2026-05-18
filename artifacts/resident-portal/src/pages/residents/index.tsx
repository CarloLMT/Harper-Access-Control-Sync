import { useState } from "react";
import { Link } from "wouter";
import { useListResidents, useDeleteResident, useSyncResident, getListResidentsQueryKey } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { Layout } from "@/components/layout";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Search, Plus, MoreHorizontal, RefreshCw, Trash2, Edit } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useToast } from "@/hooks/use-toast";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { ResidentSheet } from "@/components/resident-sheet";

export default function Residents() {
  const [search, setSearch] = useState("");
  const [role, setRole] = useState<string>("all");
  const [syncStatus, setSyncStatus] = useState<string>("all");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [syncingId, setSyncingId] = useState<number | null>(null);
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const { data: residents, isLoading } = useListResidents({
    search: search || undefined,
    role: role !== "all" ? (role as any) : undefined,
    syncStatus: syncStatus !== "all" ? (syncStatus as any) : undefined,
  });

  const deleteMutation = useDeleteResident();
  const syncMutation = useSyncResident();

  const [deleteId, setDeleteId] = useState<number | null>(null);

  const handleDelete = async () => {
    if (!deleteId) return;
    try {
      await deleteMutation.mutateAsync({ id: deleteId });
      queryClient.invalidateQueries({ queryKey: getListResidentsQueryKey() });
      if (selectedId === deleteId) setSelectedId(null);
      toast({ title: "Resident deleted successfully" });
    } catch (e) {
      toast({ title: "Failed to delete resident", variant: "destructive" });
    } finally {
      setDeleteId(null);
    }
  };

  const handleSync = async (id: number, e: React.MouseEvent) => {
    e.stopPropagation();
    setSyncingId(id);
    try {
      await syncMutation.mutateAsync({ id });
      queryClient.invalidateQueries({ queryKey: getListResidentsQueryKey() });
      toast({ title: "Resident synced successfully" });
    } catch (e) {
      toast({ title: "Failed to sync resident", variant: "destructive" });
    } finally {
      setSyncingId(null);
    }
  };

  const getStatusColor = (status: string) => {
    switch (status) {
      case "synced": return "bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-300";
      case "pending": return "bg-yellow-100 text-yellow-800 dark:bg-yellow-900/30 dark:text-yellow-300";
      case "error": return "bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-300";
      default: return "bg-gray-100 text-gray-800 dark:bg-gray-800 dark:text-gray-300";
    }
  };

  return (
    <Layout>
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row justify-between gap-4">
          <h1 className="text-3xl font-bold tracking-tight">Residents</h1>
          <Link
            href="/residents/new"
            className="inline-flex items-center justify-center rounded-md text-sm font-medium ring-offset-background transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50 bg-primary text-primary-foreground hover:bg-primary/90 h-10 px-4 py-2"
            data-testid="btn-add-resident"
          >
            <Plus className="w-4 h-4 mr-2" /> Add Resident
          </Link>
        </div>

        <div className="flex flex-col sm:flex-row gap-4 bg-card p-4 border rounded-lg">
          <div className="relative flex-1">
            <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input
              placeholder="Search by name, email, unit..."
              className="pl-9"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              data-testid="input-search-residents"
            />
          </div>
          <Select value={role} onValueChange={setRole}>
            <SelectTrigger className="w-full sm:w-[180px]" data-testid="select-role-filter">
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
          <Select value={syncStatus} onValueChange={setSyncStatus}>
            <SelectTrigger className="w-full sm:w-[180px]" data-testid="select-sync-filter">
              <SelectValue placeholder="All Sync Status" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Status</SelectItem>
              <SelectItem value="synced">Synced</SelectItem>
              <SelectItem value="pending">Pending</SelectItem>
              <SelectItem value="error">Error</SelectItem>
              <SelectItem value="not_synced">Not Synced</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div className="bg-card border rounded-lg overflow-hidden">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Role</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="w-[140px]"></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? (
                Array.from({ length: 5 }).map((_, i) => (
                  <TableRow key={i}>
                    <TableCell><Skeleton className="h-5 w-32" /><Skeleton className="h-4 w-24 mt-1" /></TableCell>
                    <TableCell><Skeleton className="h-5 w-20" /></TableCell>
                    <TableCell><Skeleton className="h-5 w-24" /></TableCell>
                    <TableCell><Skeleton className="h-8 w-8" /></TableCell>
                  </TableRow>
                ))
              ) : residents?.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={4} className="h-24 text-center text-muted-foreground">
                    No residents found.
                  </TableCell>
                </TableRow>
              ) : (
                residents?.map((resident) => (
                  <TableRow
                    key={resident.id}
                    data-testid={`resident-row-${resident.id}`}
                    className={`cursor-pointer transition-colors ${selectedId === resident.id ? "bg-muted/60" : "hover:bg-muted/40"}`}
                    onClick={() => setSelectedId(resident.id)}
                  >
                    <TableCell>
                      <div className="font-medium">{resident.firstName} {resident.lastName}</div>
                      <div className="text-sm text-muted-foreground">{resident.email}</div>
                    </TableCell>
                    <TableCell>
                      <Badge variant="secondary" className="capitalize">{resident.role}</Badge>
                    </TableCell>
                    <TableCell>
                      <Badge variant="outline" className={`capitalize ${getStatusColor(resident.syncStatus)} border-none`}>
                        {resident.syncStatus.replace('_', ' ')}
                      </Badge>
                      {resident.syncError && resident.syncStatus === "error" && (
                        <p className="text-xs text-destructive mt-1 max-w-[150px] truncate" title={resident.syncError}>
                          {resident.syncError}
                        </p>
                      )}
                    </TableCell>
                    <TableCell onClick={(e) => e.stopPropagation()}>
                      <div className="flex items-center justify-end gap-1">
                        <Button
                          variant="outline"
                          size="sm"
                          data-testid={`btn-sync-${resident.id}`}
                          disabled={syncingId === resident.id}
                          onClick={(e) => handleSync(resident.id, e)}
                          className="h-8 px-2 text-xs"
                        >
                          <RefreshCw className={`h-3.5 w-3.5 mr-1 ${syncingId === resident.id ? "animate-spin" : ""}`} />
                          Sync
                        </Button>
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button variant="ghost" size="icon" data-testid={`btn-actions-${resident.id}`}>
                              <MoreHorizontal className="h-4 w-4" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuItem className="cursor-pointer" onClick={() => setSelectedId(resident.id)}>
                              <Edit className="h-4 w-4 mr-2" /> View & Edit
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              className="cursor-pointer text-destructive focus:bg-destructive/10 focus:text-destructive"
                              onClick={() => setDeleteId(resident.id)}
                            >
                              <Trash2 className="h-4 w-4 mr-2" /> Delete
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>
      </div>

      {/* UniFi-style side panel */}
      <ResidentSheet residentId={selectedId} onClose={() => setSelectedId(null)} />

      <AlertDialog open={!!deleteId} onOpenChange={(open) => !open && setDeleteId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Are you absolutely sure?</AlertDialogTitle>
            <AlertDialogDescription>
              This action cannot be undone. This will permanently delete the resident and revoke all physical access immediately.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleDelete}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              data-testid="btn-confirm-delete"
            >
              Delete Resident
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Layout>
  );
}
