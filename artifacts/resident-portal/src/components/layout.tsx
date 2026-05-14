import { Link, useLocation } from "wouter";
import { LayoutDashboard, Users, Shield, RefreshCw, Plug, BarChart3 } from "lucide-react";
import { cn } from "@/lib/utils";

interface LayoutProps {
  children: React.ReactNode;
}

export function Layout({ children }: LayoutProps) {
  const [location] = useLocation();

  const navItems = [
    { href: "/", label: "Dashboard", icon: LayoutDashboard },
    { href: "/residents", label: "Residents", icon: Users },
    { href: "/access-policies", label: "Access Policies", icon: Shield },
    { href: "/sync", label: "Sync Center", icon: RefreshCw },
    { href: "/reports", label: "Reports", icon: BarChart3 },
    { href: "/bridge-setup", label: "Bridge Setup", icon: Plug },
  ];

  return (
    <div className="flex min-h-screen bg-muted/40">
      {/* Sidebar */}
      <aside className="w-64 border-r bg-card flex flex-col hidden md:flex">
        <div className="h-14 flex items-center px-4 border-b">
          <Shield className="h-6 w-6 text-primary mr-2" />
          <span className="font-bold text-lg">ResiSync Ops</span>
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
      </aside>

      {/* Main Content */}
      <main className="flex-1 flex flex-col">
        <div className="h-14 border-b bg-card flex items-center px-6 md:px-8 shadow-sm justify-between">
          <div className="font-medium md:hidden text-lg">ResiSync Ops</div>
        </div>
        <div className="flex-1 p-6 md:p-8 overflow-auto">
          {children}
        </div>
      </main>
    </div>
  );
}
