import { Switch, Route, Router as WouterRouter, useLocation } from "wouter";
import { useEffect } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AuthProvider, useAuth } from "@/contexts/auth-context";
import { canAccessPath } from "@/lib/admin-access";
import NotFound from "@/pages/not-found";

import Login from "@/pages/login";
import Dashboard from "@/pages/dashboard";
import Residents from "@/pages/residents";
import NewResident from "@/pages/residents/new";
import ResidentDetail from "@/pages/residents/[id]";
import AccessPolicies from "@/pages/access-policies";
import SyncCenter from "@/pages/sync";
import EastGateCatchUp from "@/pages/east-gate-catch-up";
import PlatePush from "@/pages/plate-push";
import Reports from "@/pages/reports";
import BoardReport from "@/pages/reports/board";
import BridgeSetup from "@/pages/bridge-setup";
import BoardPortal from "@/pages/board-portal";
import UsersPage from "@/pages/users";
import ImportPage from "@/pages/import";
import AmenitiesRegistration from "@/pages/amenities-registration";
import PoolRegistrations from "@/pages/pool-registrations";
import BackupPage from "@/pages/backup";
import AuditLog from "@/pages/audit";
import TicketsPage from "@/pages/tickets";
import NewTicketPage from "@/pages/tickets/new";
import TenantRegistration from "@/pages/tenant-registration";
import TenantRenewal from "@/pages/tenant-renewal";
import TenantPortal from "@/pages/tenant-portal";
import ResidentPortal from "@/pages/resident-portal";
import TenantsPage from "@/pages/tenants";
import PendingRegistrations from "@/pages/pending-registrations";
import PossibleDuplicatesPage from "@/pages/possible-duplicates";
import IntercomSync from "@/pages/intercom-sync";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 0,
      refetchOnMount: true,
      refetchOnWindowFocus: true,
      refetchOnReconnect: true,
      refetchInterval: 15_000,
    },
  },
});

function AuthRedirect({ to }: { to: string }) {
  const [, navigate] = useLocation();
  useEffect(() => { navigate(to); }, [navigate, to]);
  return null;
}

function Router() {
  const { user, isLoading } = useAuth();
  const [location] = useLocation();

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-muted/40">
        <div className="text-muted-foreground text-sm">Loading…</div>
      </div>
    );
  }

  if (!canAccessPath(user, location)) {
    return <AuthRedirect to={!user ? "/login" : user.role === "board" ? "/board" : "/"} />;
  }

  return (
    <Switch>
      {/* Always accessible */}
      <Route path="/login" component={Login} />
      <Route path="/amenities-registration" component={AmenitiesRegistration} />
      <Route path="/access-registration"><AuthRedirect to="/amenities-registration" /></Route>
      <Route path="/gate-registration"><AuthRedirect to="/amenities-registration" /></Route>
      <Route path="/pool-registration"><AuthRedirect to="/amenities-registration" /></Route>
      <Route path="/tenant-portal" component={TenantPortal} />
      <Route path="/tenant-registration" component={TenantRegistration} />
      <Route path="/tenant-renewal" component={TenantRenewal} />
      <Route path="/portal" component={ResidentPortal} />
      <Route path="/resident-portal" component={ResidentPortal} />
      <Route path="/reports/board" component={BoardReport} />

      {/* Board-only routes */}
      <Route path="/board">
        {user?.role === "board" ? <BoardPortal /> : <AuthRedirect to={user ? "/" : "/login"} />}
      </Route>

      {/* Staff-only routes */}
      <Route path="/">
        {!user ? <AuthRedirect to="/login" /> : user.role === "board" ? <AuthRedirect to="/board" /> : <Dashboard />}
      </Route>
      <Route path="/residents">
        {!user ? <AuthRedirect to="/login" /> : user.role !== "staff" ? <AuthRedirect to="/board" /> : <Residents />}
      </Route>
      <Route path="/residents/new">
        {!user ? <AuthRedirect to="/login" /> : user.role !== "staff" ? <AuthRedirect to="/board" /> : <NewResident />}
      </Route>
      <Route path="/residents/:id">
        {!user ? <AuthRedirect to="/login" /> : user.role !== "staff" ? <AuthRedirect to="/board" /> : <ResidentDetail />}
      </Route>
      <Route path="/access-policies">
        {!user ? <AuthRedirect to="/login" /> : user.role !== "staff" ? <AuthRedirect to="/board" /> : <AccessPolicies />}
      </Route>
      <Route path="/sync">
        {!user ? <AuthRedirect to="/login" /> : user.role !== "staff" ? <AuthRedirect to="/board" /> : <SyncCenter />}
      </Route>
      <Route path="/east-gate-catch-up">
        {!user ? <AuthRedirect to="/login" /> : user.role !== "staff" ? <AuthRedirect to="/board" /> : <EastGateCatchUp />}
      </Route>
      <Route path="/plate-push">
        {!user ? <AuthRedirect to="/login" /> : user.role !== "staff" ? <AuthRedirect to="/board" /> : <PlatePush />}
      </Route>
      <Route path="/reports">
        {!user ? <AuthRedirect to="/login" /> : user.role !== "staff" ? <AuthRedirect to="/board" /> : <Reports />}
      </Route>
      <Route path="/bridge-setup">
        {!user ? <AuthRedirect to="/login" /> : user.role !== "staff" ? <AuthRedirect to="/board" /> : <BridgeSetup />}
      </Route>
      <Route path="/users">
        {!user ? <AuthRedirect to="/login" /> : user.role !== "staff" ? <AuthRedirect to="/board" /> : <UsersPage />}
      </Route>
      <Route path="/import">
        {!user ? <AuthRedirect to="/login" /> : user.role !== "staff" ? <AuthRedirect to="/board" /> : <ImportPage />}
      </Route>
      <Route path="/pool-registrations">
        {!user ? <AuthRedirect to="/login" /> : user.role !== "staff" ? <AuthRedirect to="/board" /> : <PoolRegistrations />}
      </Route>
      <Route path="/backups">
        {!user ? <AuthRedirect to="/login" /> : !user.isAdmin ? <AuthRedirect to="/" /> : <BackupPage />}
      </Route>
      <Route path="/audit">
        {!user ? <AuthRedirect to="/login" /> : user.role !== "staff" ? <AuthRedirect to="/board" /> : <AuditLog />}
      </Route>
      <Route path="/tickets/new">
        {!user ? <AuthRedirect to="/login" /> : user.role !== "staff" ? <AuthRedirect to="/board" /> : <NewTicketPage />}
      </Route>
      <Route path="/tickets">
        {!user ? <AuthRedirect to="/login" /> : user.role !== "staff" ? <AuthRedirect to="/board" /> : <TicketsPage />}
      </Route>
      <Route path="/tenants">
        {!user ? <AuthRedirect to="/login" /> : user.role !== "staff" ? <AuthRedirect to="/board" /> : <TenantsPage />}
      </Route>
      <Route path="/pending-registrations">
        {!user ? <AuthRedirect to="/login" /> : user.role !== "staff" ? <AuthRedirect to="/board" /> : <PendingRegistrations />}
      </Route>
      <Route path="/possible-duplicates">
        {!user ? <AuthRedirect to="/login" /> : user.role !== "staff" ? <AuthRedirect to="/board" /> : <PossibleDuplicatesPage />}
      </Route>
      <Route path="/intercom-sync">
        {!user ? <AuthRedirect to="/login" /> : !user.isAdmin ? <AuthRedirect to="/" /> : <IntercomSync />}
      </Route>

      <Route component={NotFound} />
    </Switch>
  );
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <AuthProvider>
          <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, "")}>
            <Router />
          </WouterRouter>
        </AuthProvider>
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

export default App;
