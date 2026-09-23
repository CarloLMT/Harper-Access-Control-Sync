import { useState } from "react";
import { useLocation } from "wouter";
import { Layout } from "@/components/layout";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { ChevronLeft, Ticket } from "lucide-react";
import { useCreateTicket, getListTicketsQueryKey } from "@workspace/api-client-react";
import type { CreateTicketBody } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { useToast } from "@/hooks/use-toast";

const EMPTY_FORM: CreateTicketBody = {
  title: "",
  description: "",
  category: "general_support",
  priority: "medium",
  residentName: "",
  unitNumber: "",
  notes: "",
};

export default function NewTicketPage() {
  const [, navigate] = useLocation();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [form, setForm] = useState<CreateTicketBody>(EMPTY_FORM);

  const createMutation = useCreateTicket({
    mutation: {
      onSuccess: (data) => {
        queryClient.invalidateQueries({ queryKey: getListTicketsQueryKey() });
        const erp = (data as any).erpTicketNumber as string | null | undefined;
        const erpErr = (data as any).erpError as string | null | undefined;
        if (erp) {
          toast({
            title: "Ticket submitted",
            description: `ERP ticket #${erp} has been created.`,
          });
        } else if (erpErr) {
          toast({
            title: "Ticket saved — ERP sync failed",
            description: erpErr,
            variant: "destructive",
          });
        } else {
          toast({ title: "Ticket created", description: "The ticket has been submitted." });
        }
        navigate("/tickets");
      },
      onError: () => {
        toast({ title: "Failed to create ticket", variant: "destructive" });
      },
    },
  });

  const canSubmit = form.title.trim().length > 0 && form.description.trim().length > 0;

  return (
    <Layout>
      <div className="max-w-2xl mx-auto space-y-6 pb-12">
        {/* Back + heading */}
        <div className="flex items-start gap-2 sm:items-center sm:gap-4">
          <Button variant="ghost" size="icon" onClick={() => navigate("/tickets")}>
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <div>
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight flex items-center gap-2">
              <Ticket className="h-5 w-5" />
              New Support Ticket
            </h1>
            <p className="text-muted-foreground text-sm mt-0.5">
              Submit a maintenance, access, or general support request
            </p>
          </div>
        </div>

        {/* Ticket details */}
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Ticket Details</CardTitle>
          </CardHeader>
          <CardContent className="space-y-5">
            <div className="space-y-1.5">
              <Label htmlFor="title">
                Title <span className="text-destructive">*</span>
              </Label>
              <Input
                id="title"
                placeholder="Brief summary of the issue"
                value={form.title}
                onChange={(e) => setForm({ ...form, title: e.target.value })}
                autoFocus
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label htmlFor="category">
                  Category <span className="text-destructive">*</span>
                </Label>
                <Select
                  value={form.category}
                  onValueChange={(v) => setForm({ ...form, category: v as CreateTicketBody["category"] })}
                >
                  <SelectTrigger id="category"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="maintenance">Maintenance</SelectItem>
                    <SelectItem value="access_issue">Access Issue</SelectItem>
                    <SelectItem value="general_support">General Support</SelectItem>
                    <SelectItem value="other">Other</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="priority">Priority</Label>
                <Select
                  value={form.priority ?? "medium"}
                  onValueChange={(v) => setForm({ ...form, priority: v as CreateTicketBody["priority"] })}
                >
                  <SelectTrigger id="priority"><SelectValue /></SelectTrigger>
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
              <Label htmlFor="description">
                Description <span className="text-destructive">*</span>
              </Label>
              <Textarea
                id="description"
                placeholder="Describe the issue in detail — location, what happened, any relevant context…"
                rows={6}
                value={form.description}
                onChange={(e) => setForm({ ...form, description: e.target.value })}
              />
            </div>
          </CardContent>
        </Card>

        {/* Resident info */}
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Resident Information <span className="text-muted-foreground font-normal text-sm">(optional)</span></CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label htmlFor="residentName">Resident Name</Label>
                <Input
                  id="residentName"
                  placeholder="Full name"
                  value={form.residentName ?? ""}
                  onChange={(e) => setForm({ ...form, residentName: e.target.value })}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="unitNumber">Unit Number</Label>
                <Input
                  id="unitNumber"
                  placeholder="e.g. 204"
                  value={form.unitNumber ?? ""}
                  onChange={(e) => setForm({ ...form, unitNumber: e.target.value })}
                />
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Internal notes */}
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Internal Notes <span className="text-muted-foreground font-normal text-sm">(staff only)</span></CardTitle>
          </CardHeader>
          <CardContent>
            <Textarea
              placeholder="Any additional context for staff — not visible to residents…"
              rows={3}
              value={form.notes ?? ""}
              onChange={(e) => setForm({ ...form, notes: e.target.value })}
            />
          </CardContent>
        </Card>

        {/* Actions */}
        <div className="flex items-center justify-end gap-3">
          <Button variant="outline" onClick={() => navigate("/tickets")}>
            Cancel
          </Button>
          <Button
            onClick={() => createMutation.mutate({ data: form })}
            disabled={!canSubmit || createMutation.isPending}
          >
            {createMutation.isPending ? "Submitting…" : "Submit Ticket"}
          </Button>
        </div>
      </div>
    </Layout>
  );
}
