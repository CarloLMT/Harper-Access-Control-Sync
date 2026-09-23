import { useState } from "react";
import { Home, BarChart3, LogOut, Menu } from "lucide-react";
import { useAuth } from "@/contexts/auth-context";
import { Link, useLocation } from "wouter";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTrigger, SheetTitle, SheetHeader, SheetDescription } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";

interface BoardLayoutProps {
  children: React.ReactNode;
}

export function BoardLayout({ children }: BoardLayoutProps) {
  const { user, logout } = useAuth();
  const [location, navigate] = useLocation();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  async function handleLogout() {
    await logout();
    navigate("/login");
  }

  return (
    <div className="flex min-h-[100dvh] bg-muted/40">
      {/* Sidebar */}
      <aside className="w-64 border-r bg-card flex-col hidden md:flex h-screen sticky top-0">
        <div className="h-14 flex items-center px-4 border-b">
          <Home className="h-5 w-5 text-primary mr-2 shrink-0" />
          <div>
            <div className="font-bold text-sm leading-tight">Harpers Preserve HOA</div>
            <div className="text-xs text-muted-foreground">Board Portal</div>
          </div>
        </div>
        <nav className="flex-1 p-4 space-y-1 overflow-y-auto">
          <Link href="/board">
            <div className={cn("flex items-center px-3 py-2 text-sm font-medium rounded-md cursor-pointer transition-colors", location === "/board" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted")}>
              <BarChart3 className="h-4 w-4 mr-3 shrink-0" />
              Community Reports
            </div>
          </Link>
        </nav>
        <div className="p-4 border-t space-y-2 shrink-0">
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
      <main className="flex-1 min-w-0 flex flex-col">
        <div className="h-14 border-b bg-card flex items-center px-4 md:px-8 shadow-sm justify-between sticky top-0 z-30">
          <div className="flex items-center gap-2">
            <div className="md:hidden">
              <Sheet open={mobileMenuOpen} onOpenChange={setMobileMenuOpen}>
                <SheetTrigger asChild>
                  <Button variant="ghost" size="icon" className="h-11 w-11" aria-label="Toggle mobile menu">
                    <Menu className="h-6 w-6" />
                  </Button>
                </SheetTrigger>
                <SheetContent side="left" className="w-72 p-0 flex flex-col">
                  <SheetHeader className="p-4 border-b text-left">
                    <SheetTitle asChild>
                      <div className="flex items-center">
                        <Home className="h-5 w-5 text-primary mr-2 shrink-0" />
                        <div className="leading-tight">
                          <div className="font-bold text-sm">Harpers Preserve HOA</div>
                          <div className="text-xs text-muted-foreground font-normal">Board Portal</div>
                        </div>
                      </div>
                    </SheetTitle>
                    <SheetDescription className="sr-only">Mobile Navigation Menu</SheetDescription>
                  </SheetHeader>
                  <nav className="flex-1 p-4 space-y-1 overflow-y-auto">
                    <Link href="/board">
                      <div onClick={() => setMobileMenuOpen(false)} className={cn("flex items-center px-3 min-h-[44px] text-sm font-medium rounded-md cursor-pointer transition-colors", location === "/board" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted")}>
                        <BarChart3 className="h-4 w-4 mr-3 shrink-0" />
                        Community Reports
                      </div>
                    </Link>
                  </nav>
                  <div className="p-4 border-t space-y-2 shrink-0">
                    <div className="px-3 py-1">
                      <div className="text-xs text-muted-foreground">Signed in as</div>
                      <div className="text-sm font-medium truncate">{user?.displayName}</div>
                      <div className="text-xs text-muted-foreground capitalize">Board Member</div>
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
            </div>
            <div>
              <span className="font-semibold text-sm">Harpers Preserve</span>
              <span className="text-xs text-muted-foreground ml-2 hidden sm:inline">Board Portal</span>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <span className="text-sm text-muted-foreground hidden sm:block">
              {user?.displayName}
            </span>
            <Button
              variant="ghost"
              size="icon"
              className="h-11 w-11 sm:w-auto sm:px-3 gap-1.5"
              onClick={() => void handleLogout()}
              aria-label="Sign Out"
            >
              <LogOut className="h-5 w-5 sm:h-4 sm:w-4" />
              <span className="hidden sm:inline">Sign Out</span>
            </Button>
          </div>
        </div>
        <div className="flex-1 p-4 md:p-8 overflow-auto">
          {children}
        </div>
      </main>
    </div>
  );
}
