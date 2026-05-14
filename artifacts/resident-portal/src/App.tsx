import { Switch, Route, Router as WouterRouter } from "wouter";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import NotFound from "@/pages/not-found";

import Dashboard from "@/pages/dashboard";
import Residents from "@/pages/residents";
import NewResident from "@/pages/residents/new";
import ResidentDetail from "@/pages/residents/[id]";
import AccessPolicies from "@/pages/access-policies";
import SyncCenter from "@/pages/sync";
import Reports from "@/pages/reports";
import BoardReport from "@/pages/reports/board";
import BridgeSetup from "@/pages/bridge-setup";

const queryClient = new QueryClient();

function Router() {
  return (
    <Switch>
      <Route path="/" component={Dashboard} />
      <Route path="/residents" component={Residents} />
      <Route path="/residents/new" component={NewResident} />
      <Route path="/residents/:id" component={ResidentDetail} />
      <Route path="/access-policies" component={AccessPolicies} />
      <Route path="/sync" component={SyncCenter} />
      <Route path="/reports" component={Reports} />
      <Route path="/reports/board" component={BoardReport} />
      <Route path="/bridge-setup" component={BridgeSetup} />
      <Route component={NotFound} />
    </Switch>
  );
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, "")}>
          <Router />
        </WouterRouter>
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

export default App;
