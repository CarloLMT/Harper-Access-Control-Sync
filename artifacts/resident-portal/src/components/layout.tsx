import { useState } from "react";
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
  Menu,
  Car,
  Copy,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useAuth } from "@/contexts/auth-context";
import { useToast } from "@/hooks/use-toast";
import { canAccessPath } from "@/lib/admin-access";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTrigger, SheetTitle, SheetHeader, SheetDescription } from "@/components/ui/sheet";

interface LayoutProps {
  children: React.ReactNode;
}

export function Layout({ children }: LayoutProps) {
  const { toast } = useToast();
  const [location, navigate] = useLocation();
  const { user, logout } = useAuth();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const navItems = [
    { href: "/", label: "Dashboard", icon: LayoutDashboard },
    { href: "/residents", label: "Residents", icon: Users },
    { href: "/pending-registrations", label: "Tenant & Resident Pending Registrations", icon: ClipboardCheck },
    { href: "/access-policies", label: "Groups & Policies", icon: Shield },
    { href: "/sync", label: "Sync Center", icon: RefreshCw },
    { href: "/possible-duplicates", label: "Possible Duplicates", icon: Copy },
    { href: "/east-gate-catch-up", label: "East Gate Catch-up", icon: FastForward },
    { href: "/plate-push", label: "Plate Push", icon: Car },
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
  ].filter(item => canAccessPath(user, item.href));

  async function handleLogout() {
    try {
      await logout();
      navigate("/login");
    } catch (error) {
      toast({ title: "Logout could not be confirmed", description: error instanceof Error ? error.message : "Please retry.", variant: "destructive" });
    }
  }

  return (
    <div className="flex min-h-[100dvh] bg-muted/40">
      {/* Sidebar */}
      <aside className="w-64 border-r bg-card flex-col hidden md:flex h-screen sticky top-0">
        <div className="h-14 flex items-center px-4 border-b">
          <Shield className="h-5 w-5 text-primary mr-2 shrink-0" />
          <div>
            <div className="font-bold text-sm leading-tight">Harpers Preserve HOA</div>
            <div className="text-xs text-muted-foreground">Access Management</div>
          </div>
        </div>
        <nav className="flex-1 p-4 space-y-1 overflow-y-auto">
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
                <item.icon className="h-4 w-4 mr-3 shrink-0" />
                {item.label}
              </div>
            </Link>
          ))}
        </nav>
        <div className="p-4 border-t space-y-2 shrink-0">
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
        <div className="h-14 border-b bg-card flex items-center px-4 md:px-8 shadow-sm justify-between sticky top-0 z-30">
          <div className="flex items-center md:hidden">
            <Sheet open={mobileMenuOpen} onOpenChange={setMobileMenuOpen}>
              <SheetTrigger asChild>
                <Button variant="ghost" size="icon" className="mr-2 h-11 w-11" aria-label="Toggle mobile menu">
                  <Menu className="h-6 w-6" />
                </Button>
              </SheetTrigger>
              <SheetContent side="left" className="w-72 p-0 flex flex-col">
                <SheetHeader className="p-4 border-b text-left">
                  <SheetTitle asChild>
                    <div className="flex items-center">
                      <Shield className="h-5 w-5 text-primary mr-2 shrink-0" />
                      <div className="leading-tight">
                        <div className="font-bold text-sm">Harpers Preserve HOA</div>
                        <div className="text-xs text-muted-foreground font-normal">Access Management</div>
                      </div>
                    </div>
                  </SheetTitle>
                  <SheetDescription className="sr-only">Mobile Navigation Menu</SheetDescription>
                </SheetHeader>
                <nav className="flex-1 p-4 space-y-1 overflow-y-auto">
                  {navItems.map((item) => (
                    <Link key={item.href} href={item.href}>
                      <div
                        onClick={() => setMobileMenuOpen(false)}
                        className={cn(
                          "flex items-center px-3 min-h-[44px] text-sm font-medium rounded-md cursor-pointer transition-colors",
                          location === item.href || (location.startsWith(item.href) && item.href !== "/")
                            ? "bg-primary text-primary-foreground"
                            : "text-muted-foreground hover:bg-muted"
                        )}
                      >
                        <item.icon className="h-4 w-4 mr-3 shrink-0" />
                        {item.label}
                      </div>
                    </Link>
                  ))}
                </nav>
                <div className="p-4 border-t space-y-2 shrink-0">
                  <div className="px-3 py-1">
                    <div className="text-xs text-muted-foreground">Signed in as</div>
                    <div className="text-sm font-medium truncate">{user?.displayName ?? user?.username}</div>
                    <div className="text-xs text-muted-foreground capitalize">{user?.role}</div>
                  </div>
                  <Button
                    variant="outline"
                    className="w-full justify-start gap-2 min-h-[44px]"
                    onClick={() => {
                      setMobileMenuOpen(false);
                      void handleLogout();
                    }}
                  >
                    <LogOut className="h-4 w-4" />
                    Sign Out
                  </Button>
                </div>
              </SheetContent>
            </Sheet>
            <div className="font-medium text-sm">Harpers Preserve</div>
          </div>
          <div className="hidden md:block" />
          <Button
            variant="ghost"
            size="icon"
            className="h-11 w-11 md:hidden"
            onClick={() => void handleLogout()}
            aria-label="Sign Out"
          >
            <LogOut className="h-5 w-5" />
          </Button>
        </div>
        <div className="flex-1 p-4 md:p-8 overflow-auto">
          {children}
        </div>
      </main>
    </div>
  );
}
