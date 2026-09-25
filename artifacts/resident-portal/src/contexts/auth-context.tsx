import { createContext, useContext, useState, useEffect, useCallback, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { AuthUser } from "@workspace/api-client-react";
import { readSession, watchSession } from "@/lib/auth-session";
export type { AuthUser } from "@workspace/api-client-react";

interface AuthContextValue {
  user: AuthUser | null;
  isLoading: boolean;
  login: (username: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  refetch: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const queryClient = useQueryClient();
  const [user, setUser] = useState<AuthUser | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const currentUser = useRef<AuthUser | null>(null);
  const requestVersion = useRef(0);

  const applyUser = useCallback((next: AuthUser | null) => {
    const previous = currentUser.current;
    if (previous?.userId !== next?.userId || previous?.role !== next?.role || previous?.isAdmin !== next?.isAdmin) {
      queryClient.clear();
    }
    currentUser.current = next;
    setUser(next);
  }, [queryClient]);

  const fetchMe = useCallback(async () => {
    const version = ++requestVersion.current;
    try {
      const next = await readSession();
      if (version === requestVersion.current) applyUser(next);
    } catch {
      if (version === requestVersion.current) applyUser(null);
    } finally {
      if (version === requestVersion.current) setIsLoading(false);
    }
  }, [applyUser]);

  useEffect(() => {
    const stop = watchSession(() => { void fetchMe(); }, window, document, () => currentUser.current !== null);
    return () => {
      stop();
      ++requestVersion.current;
    };
  }, [fetchMe]);

  const login = useCallback(async (username: string, password: string) => {
    ++requestVersion.current;
    const res = await fetch("/api/auth/login", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password }),
    });
    if (!res.ok) {
      const body = (await res.json()) as { error?: string };
      throw new Error(body.error ?? "Login failed");
    }
    const data = (await res.json()) as AuthUser;
    ++requestVersion.current;
    queryClient.clear();
    applyUser(data);
    // Also upgrades an older login response during a rolling server/client update.
    await fetchMe();
  }, [queryClient, applyUser, fetchMe]);

  const logout = useCallback(async () => {
    ++requestVersion.current;
    applyUser(null);
    await fetch("/api/auth/logout", { method: "POST", credentials: "include" });
    ++requestVersion.current;
    queryClient.clear();
    applyUser(null);
  }, [queryClient, applyUser]);

  return (
    <AuthContext.Provider value={{ user, isLoading, login, logout, refetch: fetchMe }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside AuthProvider");
  return ctx;
}
