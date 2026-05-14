import { useState } from "react";
import { useLocation } from "wouter";
import { format } from "date-fns";
import { useQueryClient } from "@tanstack/react-query";
import {
  useListPortalUsers,
  useCreatePortalUser,
  useUpdatePortalUser,
  useDeletePortalUser,
  getListPortalUsersQueryKey,
} from "@workspace/api-client-react";
import { Users, PlusCircle, KeyRound, UserX, UserCheck, Trash2 } from "lucide-react";
import { Layout } from "@/components/layout";
import { useAuth } from "@/contexts/auth-context";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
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
import { useToast } from "@/hooks/use-toast";

type PortalUser = {
  id: number;
  username: string;
  displayName: string;
  role: "staff" | "board";
  isActive: boolean;
  lastLoginAt?: string | null;
  createdAt: string;
};

function CreateUserDialog({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const createUser = useCreatePortalUser();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [role, setRole] = useState<"staff" | "board">("board");
  const [error, setError] = useState("");

  function reset() {
    setUsername("");
    setPassword("");
    setDisplayName("");
    setRole("board");
    setError("");
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    if (username.length < 3) {
      setError("Username must be at least 3 characters");
      return;
    }
    if (password.length < 8) {
      setError("Password must be at least 8 characters");
      return;
    }
    if (!displayName.trim()) {
      setError("Display name is required");
      return;
    }
    try {
      await createUser.mutateAsync({ data: { username, password, displayName, role } });
      await queryClient.invalidateQueries({ queryKey: getListPortalUsersQueryKey() });
      toast({ title: "Account created", description: `${displayName} can now log in.` });
      reset();
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to create account";
      setError(msg);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) { reset(); onClose(); } }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Create Portal Account</DialogTitle>
          <DialogDescription>
            Add a new staff or board member account.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4 pt-2">
          <div className="space-y-1.5">
            <Label htmlFor="new-display-name">Full Name</Label>
            <Input
              id="new-display-name"
              placeholder="e.g. Jane Smith"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="new-username">Username</Label>
            <Input
              id="new-username"
              placeholder="e.g. jsmith"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="new-password">Password</Label>
            <Input
              id="new-password"
              type="password"
              placeholder="min. 8 characters"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label>Role</Label>
            <Select value={role} onValueChange={(v) => setRole(v as "staff" | "board")}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="board">Board Member (reports only)</SelectItem>
                <SelectItem value="staff">Staff (full access)</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {error && <p className="text-sm text-destructive">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => { reset(); onClose(); }}>
              Cancel
            </Button>
            <Button type="submit" disabled={createUser.isPending}>
              {createUser.isPending ? "Creating…" : "Create Account"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ResetPasswordDialog({
  user,
  open,
  onClose,
}: {
  user: PortalUser | null;
  open: boolean;
  onClose: () => void;
}) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const updateUser = useUpdatePortalUser();
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!user) return;
    if (password.length < 8) {
      setError("Password must be at least 8 characters");
      return;
    }
    try {
      await updateUser.mutateAsync({ id: user.id, data: { password } });
      await queryClient.invalidateQueries({ queryKey: getListPortalUsersQueryKey() });
      toast({ title: "Password updated", description: `Password reset for ${user.displayName}.` });
      setPassword("");
      setError("");
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to reset password");
    }
  }

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) { setPassword(""); setError(""); onClose(); } }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Reset Password</DialogTitle>
          <DialogDescription>
            Set a new password for <strong>{user?.displayName}</strong>.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4 pt-2">
          <div className="space-y-1.5">
            <Label htmlFor="reset-password">New Password</Label>
            <Input
              id="reset-password"
              type="password"
              placeholder="min. 8 characters"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoFocus
            />
          </div>
          {error && <p className="text-sm text-destructive">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => { setPassword(""); setError(""); onClose(); }}>
              Cancel
            </Button>
            <Button type="submit" disabled={updateUser.isPending}>
              {updateUser.isPending ? "Saving…" : "Update Password"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export default function UsersPage() {
  const { user: currentUser } = useAuth();
  const [, navigate] = useLocation();
  const { toast } = useToast();

  // Redirect non-staff
  if (currentUser && currentUser.role !== "staff") {
    navigate("/board");
    return null;
  }

  const queryClient = useQueryClient();
  const { data: users = [], isLoading } = useListPortalUsers();
  const updateUser = useUpdatePortalUser();
  const deleteUser = useDeletePortalUser();

  const [showCreate, setShowCreate] = useState(false);
  const [resetTarget, setResetTarget] = useState<PortalUser | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<PortalUser | null>(null);

  async function toggleActive(u: PortalUser) {
    try {
      await updateUser.mutateAsync({ id: u.id, data: { isActive: !u.isActive } });
      await queryClient.invalidateQueries({ queryKey: getListPortalUsersQueryKey() });
      toast({
        title: u.isActive ? "Account deactivated" : "Account activated",
        description: `${u.displayName}'s account is now ${u.isActive ? "deactivated" : "active"}.`,
      });
    } catch {
      toast({ title: "Error", description: "Failed to update account status.", variant: "destructive" });
    }
  }

  async function handleDelete() {
    if (!deleteTarget) return;
    try {
      await deleteUser.mutateAsync({ id: deleteTarget.id });
      await queryClient.invalidateQueries({ queryKey: getListPortalUsersQueryKey() });
      toast({ title: "Account deleted", description: `${deleteTarget.displayName}'s account has been removed.` });
      setDeleteTarget(null);
    } catch {
      toast({ title: "Error", description: "Failed to delete account.", variant: "destructive" });
    }
  }

  return (
    <Layout>
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h1 className="text-3xl font-bold tracking-tight flex items-center gap-2">
              <Users className="h-7 w-7" />
              Portal Users
            </h1>
            <p className="text-muted-foreground text-sm mt-1">
              Manage staff and board member accounts
            </p>
          </div>
          <Button onClick={() => setShowCreate(true)} className="gap-2">
            <PlusCircle className="h-4 w-4" />
            Add Account
          </Button>
        </div>

        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">Accounts</CardTitle>
            <CardDescription>
              Staff have full access. Board members can only view community reports with anonymized resident data.
            </CardDescription>
          </CardHeader>
          <CardContent className="p-0">
            {isLoading ? (
              <div className="p-6 text-center text-muted-foreground text-sm">Loading…</div>
            ) : users.length === 0 ? (
              <div className="p-6 text-center text-muted-foreground text-sm">No accounts found.</div>
            ) : (
              <div className="divide-y">
                {(users as PortalUser[]).map((u) => (
                  <div key={u.id} className="flex items-center gap-4 px-6 py-4">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-medium text-sm">{u.displayName}</span>
                        <Badge
                          variant="outline"
                          className={
                            u.role === "staff"
                              ? "border-blue-400 text-blue-700 dark:text-blue-400 text-xs"
                              : "border-purple-400 text-purple-700 dark:text-purple-400 text-xs"
                          }
                        >
                          {u.role}
                        </Badge>
                        {!u.isActive && (
                          <Badge variant="outline" className="border-muted-foreground text-muted-foreground text-xs">
                            deactivated
                          </Badge>
                        )}
                        {u.id === currentUser?.userId && (
                          <Badge variant="outline" className="text-xs">you</Badge>
                        )}
                      </div>
                      <div className="text-xs text-muted-foreground mt-0.5 flex gap-3 flex-wrap">
                        <span>@{u.username}</span>
                        {u.lastLoginAt ? (
                          <span>Last login {format(new Date(u.lastLoginAt), "MMM d, yyyy")}</span>
                        ) : (
                          <span>Never logged in</span>
                        )}
                        <span>Created {format(new Date(u.createdAt), "MMM d, yyyy")}</span>
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <Button
                        size="sm"
                        variant="ghost"
                        className="gap-1.5 text-xs h-8"
                        onClick={() => setResetTarget(u)}
                        title="Reset password"
                      >
                        <KeyRound className="h-3.5 w-3.5" />
                        Reset PW
                      </Button>
                      {u.id !== currentUser?.userId && (
                        <>
                          <Button
                            size="sm"
                            variant="ghost"
                            className="gap-1.5 text-xs h-8"
                            onClick={() => void toggleActive(u)}
                            title={u.isActive ? "Deactivate account" : "Activate account"}
                          >
                            {u.isActive ? (
                              <UserX className="h-3.5 w-3.5 text-amber-600" />
                            ) : (
                              <UserCheck className="h-3.5 w-3.5 text-green-600" />
                            )}
                            {u.isActive ? "Deactivate" : "Activate"}
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            className="gap-1.5 text-xs h-8 text-destructive hover:text-destructive"
                            onClick={() => setDeleteTarget(u)}
                            title="Delete account"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      <CreateUserDialog open={showCreate} onClose={() => setShowCreate(false)} />
      <ResetPasswordDialog
        user={resetTarget}
        open={resetTarget !== null}
        onClose={() => setResetTarget(null)}
      />

      <AlertDialog open={deleteTarget !== null} onOpenChange={(v) => { if (!v) setDeleteTarget(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete account?</AlertDialogTitle>
            <AlertDialogDescription>
              This will permanently delete {deleteTarget?.displayName}&apos;s account. They will no longer be
              able to log in. This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => void handleDelete()}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              Delete Account
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Layout>
  );
}
