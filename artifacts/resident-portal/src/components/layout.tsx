import { Link, useLocation } from "wouter";
import {
  LayoutDashboard,
  Users,
  Shield,
  RefreshCw,
  FastForward,
  Plug,
  BarChart3,
  UserCog,
  LogOut,
  Download,
  Waves,
  Database,
  ClipboardList,
  Ticket,
  Home,
  ClipboardCheck,
  PhoneCall,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useAuth } from "@/contexts/auth-context";
import { Button } from "@/components/ui/button";

interface LayoutProps {
  children: React.ReactNode;
}

export function Layout({ children }: LayoutProps) {
  const [location, navigate] = useLocation();
  const { user, logout } = useAuth();

  const navItems = [
    { href: "/", label: "Dashboard", icon: LayoutDashboard },
    { href: "/residents", label: "Residents", icon: Users },
    { href: "/pending-registrations", label: "Tenant & Resident Pending Registrations", icon: ClipboardCheck },
    { href: "/access-policies", label: "Groups & Policies", icon: Shield },
    { href: "/sync", label: "Sync Center", icon: RefreshCw },
    { href: "/east-gate-catch-up", label: "East Gate Catch-up", icon: FastForward },
    { href: "/intercom-sync", label: "Intercom Sync", icon: PhoneCall },
    { href: "/reports", label: "Reports", icon: BarChart3 },
    { href: "/audit", label: "Audit Log", icon: ClipboardList },
    { href: "/tickets", label: "Tickets", icon: Ticket },
    { href: "/pool-registrations", label: "Amenities Registrations", icon: Waves },
    { href: "/tenants", label: "Tenant Registrations", icon: Home },
    { href: "/import", label: "Import from UniFi", icon: Download },
    { href: "/bridge-setup", label: "Bridge Setup", icon: Plug },
    { href: "/backups", label: "DB Backups", icon: Database },
    { href: "/users", label: "Users", icon: UserCog },
  ];

  async function handleLogout() {
    await logout();
    navigate("/login");
  }

  return (
    <div className="flex min-h-screen bg-muted/40">
      {/* Sidebar */}
      <aside className="w-64 border-r bg-card flex flex-col hidden md:flex h-screen sticky top-0">
        <div className="h-14 flex items-center px-4 border-b">
          <Shield className="h-5 w-5 text-primary mr-2 shrink-0" />
          <div>
            <div className="font-bold text-sm leading-tight">Harpers Preserve HOA</div>
            <div className="text-xs text-muted-foreground">Access Management</div>
          </div>
        </div>
        <nav className="flex-1 p-4 space-y-1">
          {navItems.map((item) => (
            <Link key={item.href} href={item.href}>
              <div
                className={cn(
                  "flex items-center px-3 py-2 text-sm font-medium rounded-md cursor-pointer transition-colors",
                  location === item.href || (location.startsWith(item.href) && item.href !== "/")
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:bg-muted"
                )}
                data-testid={`nav-${item.label.toLowerCase().replace(" ", "-")}`}
              >
                <item.icon className="h-4 w-4 mr-3" />
                {item.label}
              </div>
            </Link>
          ))}
        </nav>
        <div className="p-4 border-t space-y-2">
          <div className="px-3 py-1">
            <div className="text-xs text-muted-foreground">Signed in as</div>
            <div className="text-sm font-medium truncate">{user?.displayName ?? user?.username}</div>
            <div className="text-xs text-muted-foreground capitalize">{user?.role}</div>
          </div>
          <Button
            variant="outline"
            size="sm"
            className="w-full justify-start gap-2"
            onClick={() => void handleLogout()}
          >
            <LogOut className="h-4 w-4" />
            Sign Out
          </Button>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 min-w-0 flex flex-col">
        <div className="h-14 border-b bg-card flex items-center px-6 md:px-8 shadow-sm justify-between">
          <div className="font-medium md:hidden text-sm">Harpers Preserve HOA</div>
          <div className="hidden md:block" />
          <Button
            variant="ghost"
            size="sm"
            className="gap-1.5 md:hidden"
            onClick={() => void handleLogout()}
          >
            <LogOut className="h-4 w-4" />
          </Button>
        </div>
        <div className="flex-1 p-6 md:p-8 overflow-auto">
          {children}
        </div>
      </main>
    </div>
  );
}
