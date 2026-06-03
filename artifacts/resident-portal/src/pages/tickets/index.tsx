import { useState } from "react";
import { Layout } from "@/components/layout";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Sheet, SheetContent, SheetHeader, SheetTitle,
} from "@/components/ui/sheet";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Ticket, Search, MoreHorizontal, Plus, Trash2, Edit, CheckCircle2, Clock, CircleDot, XCircle, AlertTriangle, ChevronDown,
} from "lucide-react";
import {
  useListTickets,
  useCreateTicket,
  useUpdateTicket,
  useDeleteTicket,
  getListTicketsQueryKey,
} from "@workspace/api-client-react";
import type { Ticket as TicketType, CreateTicketBody, UpdateTicketBody } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/contexts/auth-context";

const STATUS_CONFIG: Record<string, { label: string; color: string; icon: React.ElementType }> = {
  open: { label: "Open", color: "bg-blue-100 text-blue-800 dark:bg-blue-900/30 dark:text-blue-300", icon: CircleDot },
  in_progress: { label: "In Progress", color: "bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300", icon: Clock },
  resolved: { label: "Resolved", color: "bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-300", icon: CheckCircle2 },
  closed: { label: "Closed", color: "bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-400", icon: XCircle },
};

const PRIORITY_CONFIG: Record<string, { label: string; color: string }> = {
  low: { label: "Low", color: "bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-400" },
  medium: { label: "Medium", color: "bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300" },
  high: { label: "High", color: "bg-orange-100 text-orange-700 dark:bg-orange-900/30 dark:text-orange-300" },
  urgent: { label: "Urgent", color: "bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-300" },
};

const CATEGORY_LABELS: Record<string, string> = {
  maintenance: "Maintenance",
  access_issue: "Access Issue",
  general_support: "General Support",
  other: "Other",
};

const EMPTY_FORM: CreateTicketBody = {
  title: "",
  description: "",
  category: "general_support",
  priority: "medium",
  residentName: "",
  unitNumber: "",
  notes: "",
};

function StatusBadge({ status }: { status: string }) {
  const cfg = STATUS_CONFIG[status] ?? STATUS_CONFIG.open;
  const Icon = cfg.icon;
  return (
    <span className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-xs font-medium ${cfg.color}`}>
      <Icon className="h-3 w-3" />
      {cfg.label}
    </span>
  );
}

function PriorityBadge({ priority }: { priority: string }) {
  const cfg = PRIORITY_CONFIG[priority] ?? PRIORITY_CONFIG.medium;
  return (
    <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${cfg.color}`}>
      {cfg.label}
    </span>
  );
}

export default function TicketsPage() {
  const [search, setSearch] = useState("");
  const [filterStatus, setFilterStatus] = useState("all");
  const [filterPriority, setFilterPriority] = useState("all");
  const [filterCategory, setFilterCategory] = useState("all");

  const [showCreateDialog, setShowCreateDialog] = useState(false);
  const [form, setForm] = useState<CreateTicketBody>(EMPTY_FORM);

  const [selectedTicket, setSelectedTicket] = useState<TicketType | null>(null);
  const [editForm, setEditForm] = useState<UpdateTicketBody>({});
  const [isEditing, setIsEditing] = useState(false);

  const [deleteId, setDeleteId] = useState<number | null>(null);

  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { user } = useAuth();

  const { data: tickets, isLoading } = useListTickets({
    search: search || undefined,
    status: filterStatus !== "all" ? (filterStatus as "open" | "in_progress" | "resolved" | "closed") : undefined,
    priority: filterPriority !== "all" ? (filterPriority as "low" | "medium" | "high" | "urgent") : undefined,
    category: filterCategory !== "all" ? (filterCategory as "maintenance" | "access_issue" | "general_support" | "other") : undefined,
  });

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: getListTicketsQueryKey() });
  };

  const createMutation = useCreateTicket({
    mutation: {
      onSuccess: () => {
        invalidate();
        setShowCreateDialog(false);
        setForm(EMPTY_FORM);
        toast({ title: "Ticket created", description: "The ticket has been submitted." });
      },
      onError: () => {
        toast({ title: "Failed to create ticket", variant: "destructive" });
      },
    },
  });

  const updateMutation = useUpdateTicket({
    mutation: {
      onSuccess: (updated) => {
        invalidate();
        setSelectedTicket(updated);
        setIsEditing(false);
        toast({ title: "Ticket updated" });
      },
      onError: () => {
        toast({ title: "Failed to update ticket", variant: "destructive" });
      },
    },
  });

  const deleteMutation = useDeleteTicket({
    mutation: {
      onSuccess: () => {
        invalidate();
        setDeleteId(null);
        setSelectedTicket(null);
        toast({ title: "Ticket deleted" });
      },
      onError: () => {
        toast({ title: "Failed to delete ticket", variant: "destructive" });
      },
    },
  });

  const handleCreate = () => {
    if (!form.title.trim() || !form.description.trim()) return;
    createMutation.mutate({ data: form });
  };

  const handleUpdate = () => {
    if (!selectedTicket) return;
    updateMutation.mutate({ id: selectedTicket.id, data: editForm });
  };

  const handleStatusChange = (ticket: TicketType, status: string) => {
    updateMutation.mutate({
      id: ticket.id,
      data: { status: status as UpdateTicketBody["status"] },
    });
    if (selectedTicket?.id === ticket.id) {
      setSelectedTicket({ ...ticket, status: status as TicketType["status"] });
    }
  };

  const openEdit = (ticket: TicketType) => {
    setEditForm({
      title: ticket.title,
      description: ticket.description,
      category: ticket.category,
      priority: ticket.priority,
      status: ticket.status,
      residentName: ticket.residentName ?? "",
      unitNumber: ticket.unitNumber ?? "",
      assignedTo: ticket.assignedTo ?? "",
      notes: ticket.notes ?? "",
    });
    setIsEditing(true);
  };

  // Summary counts
  const openCount = tickets?.filter((t) => t.status === "open").length ?? 0;
  const inProgressCount = tickets?.filter((t) => t.status === "in_progress").length ?? 0;
  const urgentCount = tickets?.filter((t) => t.priority === "urgent" && t.status !== "closed" && t.status !== "resolved").length ?? 0;

  return (
    <Layout>
      <div className="space-y-6">
        {/* Header */}
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
              <Ticket className="h-6 w-6" />
              Support Tickets
            </h1>
            <p className="text-muted-foreground text-sm mt-1">
              Track and manage maintenance, access, and support requests
            </p>
          </div>
          <Button onClick={() => { setForm(EMPTY_FORM); setShowCreateDialog(true); }}>
            <Plus className="h-4 w-4 mr-2" />
            New Ticket
          </Button>
        </div>

        {/* Summary cards */}
        <div className="grid grid-cols-3 gap-4">
          <Card>
            <CardContent className="p-4 flex items-center gap-3">
              <CircleDot className="h-8 w-8 text-blue-500 shrink-0" />
              <div>
                <div className="text-2xl font-bold">{openCount}</div>
                <div className="text-sm text-muted-foreground">Open</div>
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4 flex items-center gap-3">
              <Clock className="h-8 w-8 text-amber-500 shrink-0" />
              <div>
                <div className="text-2xl font-bold">{inProgressCount}</div>
                <div className="text-sm text-muted-foreground">In Progress</div>
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4 flex items-center gap-3">
              <AlertTriangle className="h-8 w-8 text-red-500 shrink-0" />
              <div>
                <div className="text-2xl font-bold">{urgentCount}</div>
                <div className="text-sm text-muted-foreground">Urgent</div>
              </div>
            </CardContent>
          </Card>
        </div>

        {/* Filters */}
        <div className="flex flex-wrap gap-3 items-center">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              placeholder="Search tickets…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="pl-9"
            />
          </div>
          <Select value={filterStatus} onValueChange={setFilterStatus}>
            <SelectTrigger className="w-[140px]">
              <SelectValue placeholder="Status" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All statuses</SelectItem>
              <SelectItem value="open">Open</SelectItem>
              <SelectItem value="in_progress">In Progress</SelectItem>
              <SelectItem value="resolved">Resolved</SelectItem>
              <SelectItem value="closed">Closed</SelectItem>
            </SelectContent>
          </Select>
          <Select value={filterPriority} onValueChange={setFilterPriority}>
            <SelectTrigger className="w-[140px]">
              <SelectValue placeholder="Priority" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All priorities</SelectItem>
              <SelectItem value="urgent">Urgent</SelectItem>
              <SelectItem value="high">High</SelectItem>
              <SelectItem value="medium">Medium</SelectItem>
              <SelectItem value="low">Low</SelectItem>
            </SelectContent>
          </Select>
          <Select value={filterCategory} onValueChange={setFilterCategory}>
            <SelectTrigger className="w-[160px]">
              <SelectValue placeholder="Category" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All categories</SelectItem>
              <SelectItem value="maintenance">Maintenance</SelectItem>
              <SelectItem value="access_issue">Access Issue</SelectItem>
              <SelectItem value="general_support">General Support</SelectItem>
              <SelectItem value="other">Other</SelectItem>
            </SelectContent>
          </Select>
        </div>

        {/* Table */}
        <div className="bg-card border rounded-lg overflow-hidden">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Title</TableHead>
                <TableHead>Category</TableHead>
                <TableHead>Priority</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Resident / Unit</TableHead>
                <TableHead>Created</TableHead>
                <TableHead className="w-[60px]"></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? (
                Array.from({ length: 5 }).map((_, i) => (
                  <TableRow key={i}>
                    {Array.from({ length: 7 }).map((__, j) => (
                      <TableCell key={j}><Skeleton className="h-5 w-full" /></TableCell>
                    ))}
                  </TableRow>
                ))
              ) : tickets?.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={7} className="h-24 text-center text-muted-foreground">
                    No tickets found.
                  </TableCell>
                </TableRow>
              ) : (
                tickets?.map((ticket) => (
                  <TableRow
                    key={ticket.id}
                    className="cursor-pointer hover:bg-muted/40 transition-colors"
                    onClick={() => { setSelectedTicket(ticket); setIsEditing(false); }}
                  >
                    <TableCell>
                      <div className="font-medium">{ticket.title}</div>
                      <div className="text-xs text-muted-foreground truncate max-w-[220px]">{ticket.description}</div>
                    </TableCell>
                    <TableCell>
                      <Badge variant="secondary" className="text-xs">{CATEGORY_LABELS[ticket.category] ?? ticket.category}</Badge>
                    </TableCell>
                    <TableCell>
                      <PriorityBadge priority={ticket.priority} />
                    </TableCell>
                    <TableCell>
                      <StatusBadge status={ticket.status} />
                    </TableCell>
                    <TableCell>
                      {ticket.residentName ? (
                        <div>
                          <div className="text-sm">{ticket.residentName}</div>
                          {ticket.unitNumber && <div className="text-xs text-muted-foreground">Unit {ticket.unitNumber}</div>}
                        </div>
                      ) : (
                        <span className="text-muted-foreground text-sm">—</span>
                      )}
                    </TableCell>
                    <TableCell className="text-sm text-muted-foreground">
                      {new Date(ticket.createdAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })}
                    </TableCell>
                    <TableCell onClick={(e) => e.stopPropagation()}>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button variant="ghost" size="icon">
                            <MoreHorizontal className="h-4 w-4" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem onClick={() => { setSelectedTicket(ticket); setIsEditing(false); }}>
                            <Edit className="h-4 w-4 mr-2" /> View & Edit
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                          {ticket.status !== "in_progress" && (
                            <DropdownMenuItem onClick={() => handleStatusChange(ticket, "in_progress")}>
                              <Clock className="h-4 w-4 mr-2" /> Mark In Progress
                            </DropdownMenuItem>
                          )}
                          {ticket.status !== "resolved" && (
                            <DropdownMenuItem onClick={() => handleStatusChange(ticket, "resolved")}>
                              <CheckCircle2 className="h-4 w-4 mr-2" /> Mark Resolved
                            </DropdownMenuItem>
                          )}
                          {ticket.status !== "closed" && (
                            <DropdownMenuItem onClick={() => handleStatusChange(ticket, "closed")}>
                              <XCircle className="h-4 w-4 mr-2" /> Close Ticket
                            </DropdownMenuItem>
                          )}
                          {ticket.status !== "open" && (
                            <DropdownMenuItem onClick={() => handleStatusChange(ticket, "open")}>
                              <CircleDot className="h-4 w-4 mr-2" /> Reopen
                            </DropdownMenuItem>
                          )}
                          <DropdownMenuSeparator />
                          <DropdownMenuItem
                            className="text-destructive focus:text-destructive"
                            onClick={() => setDeleteId(ticket.id)}
                          >
                            <Trash2 className="h-4 w-4 mr-2" /> Delete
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
      </div>

      {/* ── Create Ticket Dialog ── */}
      <Dialog open={showCreateDialog} onOpenChange={setShowCreateDialog}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>New Support Ticket</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-1.5">
              <Label>Title <span className="text-destructive">*</span></Label>
              <Input
                placeholder="Brief summary of the issue"
                value={form.title}
                onChange={(e) => setForm({ ...form, title: e.target.value })}
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>Category <span className="text-destructive">*</span></Label>
                <Select value={form.category} onValueChange={(v) => setForm({ ...form, category: v as CreateTicketBody["category"] })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="maintenance">Maintenance</SelectItem>
                    <SelectItem value="access_issue">Access Issue</SelectItem>
                    <SelectItem value="general_support">General Support</SelectItem>
                    <SelectItem value="other">Other</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label>Priority</Label>
                <Select value={form.priority ?? "medium"} onValueChange={(v) => setForm({ ...form, priority: v as CreateTicketBody["priority"] })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="low">Low</SelectItem>
                    <SelectItem value="medium">Medium</SelectItem>
                    <SelectItem value="high">High</SelectItem>
                    <SelectItem value="urgent">Urgent</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="space-y-1.5">
              <Label>Description <span className="text-destructive">*</span></Label>
              <Textarea
                placeholder="Describe the issue in detail…"
                rows={4}
                value={form.description}
                onChange={(e) => setForm({ ...form, description: e.target.value })}
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>Resident Name</Label>
                <Input
                  placeholder="Optional"
                  value={form.residentName ?? ""}
                  onChange={(e) => setForm({ ...form, residentName: e.target.value })}
                />
              </div>
              <div className="space-y-1.5">
                <Label>Unit Number</Label>
                <Input
                  placeholder="Optional"
                  value={form.unitNumber ?? ""}
                  onChange={(e) => setForm({ ...form, unitNumber: e.target.value })}
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label>Internal Notes</Label>
              <Textarea
                placeholder="Any internal notes for staff…"
                rows={2}
                value={form.notes ?? ""}
                onChange={(e) => setForm({ ...form, notes: e.target.value })}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowCreateDialog(false)}>Cancel</Button>
            <Button
              onClick={handleCreate}
              disabled={!form.title.trim() || !form.description.trim() || createMutation.isPending}
            >
              {createMutation.isPending ? "Submitting…" : "Submit Ticket"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Ticket Detail Sheet ── */}
      <Sheet open={!!selectedTicket} onOpenChange={(open) => { if (!open) { setSelectedTicket(null); setIsEditing(false); } }}>
        <SheetContent className="w-full sm:max-w-lg overflow-y-auto">
          {selectedTicket && (
            <>
              <SheetHeader className="mb-4">
                <SheetTitle className="flex items-center gap-2 pr-8">
                  <Ticket className="h-5 w-5 shrink-0" />
                  <span className="truncate">#{selectedTicket.id} — {selectedTicket.title}</span>
                </SheetTitle>
              </SheetHeader>

              {!isEditing ? (
                <div className="space-y-5">
                  {/* Status + Priority row */}
                  <div className="flex items-center gap-3 flex-wrap">
                    <StatusBadge status={selectedTicket.status} />
                    <PriorityBadge priority={selectedTicket.priority} />
                    <Badge variant="secondary">{CATEGORY_LABELS[selectedTicket.category] ?? selectedTicket.category}</Badge>
                  </div>

                  {/* Quick status change */}
                  <div className="flex items-center gap-2">
                    <span className="text-sm text-muted-foreground">Change status:</span>
                    {Object.entries(STATUS_CONFIG)
                      .filter(([k]) => k !== selectedTicket.status)
                      .map(([k, cfg]) => {
                        const Icon = cfg.icon;
                        return (
                          <Button
                            key={k}
                            variant="outline"
                            size="sm"
                            className="h-7 text-xs"
                            disabled={updateMutation.isPending}
                            onClick={() => handleStatusChange(selectedTicket, k)}
                          >
                            <Icon className="h-3 w-3 mr-1" />
                            {cfg.label}
                          </Button>
                        );
                      })}
                  </div>

                  <div className="space-y-3 text-sm">
                    <div>
                      <div className="text-muted-foreground font-medium mb-1">Description</div>
                      <p className="whitespace-pre-wrap">{selectedTicket.description}</p>
                    </div>
                    {(selectedTicket.residentName || selectedTicket.unitNumber) && (
                      <div>
                        <div className="text-muted-foreground font-medium mb-1">Resident</div>
                        <p>{selectedTicket.residentName}{selectedTicket.unitNumber ? ` — Unit ${selectedTicket.unitNumber}` : ""}</p>
                      </div>
                    )}
                    {selectedTicket.assignedTo && (
                      <div>
                        <div className="text-muted-foreground font-medium mb-1">Assigned To</div>
                        <p>{selectedTicket.assignedTo}</p>
                      </div>
                    )}
                    {selectedTicket.notes && (
                      <div>
                        <div className="text-muted-foreground font-medium mb-1">Internal Notes</div>
                        <p className="whitespace-pre-wrap">{selectedTicket.notes}</p>
                      </div>
                    )}
                    <div className="text-xs text-muted-foreground space-y-1 pt-2 border-t">
                      <div>Created: {new Date(selectedTicket.createdAt).toLocaleString()}</div>
                      {selectedTicket.createdBy && <div>By: {selectedTicket.createdBy}</div>}
                      {selectedTicket.resolvedAt && <div>Resolved: {new Date(selectedTicket.resolvedAt).toLocaleString()}</div>}
                    </div>
                  </div>

                  <div className="flex gap-2 pt-2">
                    <Button variant="outline" className="flex-1" onClick={() => openEdit(selectedTicket)}>
                      <Edit className="h-4 w-4 mr-2" /> Edit
                    </Button>
                    <Button
                      variant="destructive"
                      size="icon"
                      onClick={() => setDeleteId(selectedTicket.id)}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
              ) : (
                /* Edit form */
                <div className="space-y-4">
                  <div className="space-y-1.5">
                    <Label>Title</Label>
                    <Input
                      value={editForm.title ?? ""}
                      onChange={(e) => setEditForm({ ...editForm, title: e.target.value })}
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <Label>Category</Label>
                      <Select value={editForm.category ?? selectedTicket.category} onValueChange={(v) => setEditForm({ ...editForm, category: v as UpdateTicketBody["category"] })}>
                        <SelectTrigger><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="maintenance">Maintenance</SelectItem>
                          <SelectItem value="access_issue">Access Issue</SelectItem>
                          <SelectItem value="general_support">General Support</SelectItem>
                          <SelectItem value="other">Other</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-1.5">
                      <Label>Priority</Label>
                      <Select value={editForm.priority ?? selectedTicket.priority} onValueChange={(v) => setEditForm({ ...editForm, priority: v as UpdateTicketBody["priority"] })}>
                        <SelectTrigger><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="low">Low</SelectItem>
                          <SelectItem value="medium">Medium</SelectItem>
                          <SelectItem value="high">High</SelectItem>
                          <SelectItem value="urgent">Urgent</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    <Label>Status</Label>
                    <Select value={editForm.status ?? selectedTicket.status} onValueChange={(v) => setEditForm({ ...editForm, status: v as UpdateTicketBody["status"] })}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="open">Open</SelectItem>
                        <SelectItem value="in_progress">In Progress</SelectItem>
                        <SelectItem value="resolved">Resolved</SelectItem>
                        <SelectItem value="closed">Closed</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1.5">
                    <Label>Description</Label>
                    <Textarea
                      rows={4}
                      value={editForm.description ?? ""}
                      onChange={(e) => setEditForm({ ...editForm, description: e.target.value })}
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <Label>Resident Name</Label>
                      <Input
                        value={editForm.residentName ?? ""}
                        onChange={(e) => setEditForm({ ...editForm, residentName: e.target.value })}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label>Unit Number</Label>
                      <Input
                        value={editForm.unitNumber ?? ""}
                        onChange={(e) => setEditForm({ ...editForm, unitNumber: e.target.value })}
                      />
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    <Label>Assigned To</Label>
                    <Input
                      placeholder="Staff member name"
                      value={editForm.assignedTo ?? ""}
                      onChange={(e) => setEditForm({ ...editForm, assignedTo: e.target.value })}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label>Internal Notes</Label>
                    <Textarea
                      rows={2}
                      value={editForm.notes ?? ""}
                      onChange={(e) => setEditForm({ ...editForm, notes: e.target.value })}
                    />
                  </div>
                  <div className="flex gap-2 pt-1">
                    <Button
                      className="flex-1"
                      onClick={handleUpdate}
                      disabled={updateMutation.isPending}
                    >
                      {updateMutation.isPending ? "Saving…" : "Save Changes"}
                    </Button>
                    <Button variant="outline" onClick={() => setIsEditing(false)}>Cancel</Button>
                  </div>
                </div>
              )}
            </>
          )}
        </SheetContent>
      </Sheet>

      {/* ── Delete Confirm ── */}
      <AlertDialog open={deleteId !== null} onOpenChange={(open) => { if (!open) setDeleteId(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete ticket?</AlertDialogTitle>
            <AlertDialogDescription>
              This will permanently remove the ticket and cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => deleteId !== null && deleteMutation.mutate({ id: deleteId })}
              disabled={deleteMutation.isPending}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Layout>
  );
}
