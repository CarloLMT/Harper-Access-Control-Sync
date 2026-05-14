import { Home, BarChart3, LogOut } from "lucide-react";
import { useAuth } from "@/contexts/auth-context";
import { useLocation } from "wouter";
import { Button } from "@/components/ui/button";

interface BoardLayoutProps {
  children: React.ReactNode;
}

export function BoardLayout({ children }: BoardLayoutProps) {
  const { user, logout } = useAuth();
  const [, navigate] = useLocation();

  async function handleLogout() {
    await logout();
    navigate("/login");
  }

  return (
    <div className="flex min-h-screen bg-muted/40">
      {/* Sidebar */}
      <aside className="w-64 border-r bg-card flex flex-col hidden md:flex">
        <div className="h-14 flex items-center px-4 border-b">
          <Home className="h-5 w-5 text-primary mr-2" />
          <div>
            <div className="font-bold text-sm leading-tight">Harpers Preserve HOA</div>
            <div className="text-xs text-muted-foreground">Board Portal</div>
          </div>
        </div>
        <nav className="flex-1 p-4 space-y-1">
          <div className="flex items-center px-3 py-2 text-sm font-medium rounded-md bg-primary text-primary-foreground">
            <BarChart3 className="h-4 w-4 mr-3" />
            Community Reports
          </div>
        </nav>
        <div className="p-4 border-t space-y-2">
          <div className="px-3 py-1">
            <div className="text-xs text-muted-foreground">Signed in as</div>
            <div className="text-sm font-medium truncate">{user?.displayName}</div>
            <div className="text-xs text-muted-foreground capitalize">Board Member</div>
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
      <main className="flex-1 flex flex-col">
        <div className="h-14 border-b bg-card flex items-center px-6 shadow-sm justify-between">
          <div className="flex items-center gap-2">
            <Home className="h-5 w-5 text-primary md:hidden" />
            <div>
              <span className="font-semibold text-sm">Harpers Preserve HOA</span>
              <span className="text-xs text-muted-foreground ml-2 hidden sm:inline">Board Portal</span>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <span className="text-sm text-muted-foreground hidden sm:block">
              {user?.displayName}
            </span>
            <Button
              variant="ghost"
              size="sm"
              className="gap-1.5"
              onClick={() => void handleLogout()}
            >
              <LogOut className="h-4 w-4" />
              <span className="hidden sm:inline">Sign Out</span>
            </Button>
          </div>
        </div>
        <div className="flex-1 p-6 md:p-8 overflow-auto">
          {children}
        </div>
      </main>
    </div>
  );
}
