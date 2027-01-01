"use client";

import { useQueryClient } from "@tanstack/react-query";
import { usePathname, useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { getAppHydrated, getServerAppHydrated, subscribeAppHydrated } from "@/i18n/locale";
import { apiRequest } from "@/lib/api-client";
import {
  clearAccessToken,
  readAccessToken,
  writeAccessToken,
  type AuthCustomer,
  type AuthResponse,
} from "@/lib/auth-storage";

type AuthStatus = "loading" | "authenticated" | "unauthenticated";

type AuthContextValue = {
  status: AuthStatus;
  customer: AuthCustomer | null;
  login: (phone: string, password: string) => Promise<void>;
  signup: (firstName: string, lastName: string, phone: string, password: string) => Promise<void>;
  logout: () => void;
};

const AuthContext = createContext<AuthContextValue | null>(null);
const AUTH_ROUTES = new Set(["/login", "/signup", "/forgot-password"]);

export function AuthProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<AuthStatus>("loading");
  const [customer, setCustomer] = useState<AuthCustomer | null>(null);
  const hydrated = useSyncExternalStore(subscribeAppHydrated, getAppHydrated, getServerAppHydrated);

  const applySession = useCallback((session: AuthResponse) => {
    writeAccessToken(session.accessToken);
    setCustomer(session.customer);
    setStatus("authenticated");
  }, []);

  const clearSession = useCallback(() => {
    clearAccessToken();
    setCustomer(null);
    setStatus("unauthenticated");
    queryClient.clear();
  }, [queryClient]);

  useEffect(() => {
    if (!hydrated) return;
    let cancelled = false;

    async function resolveSession() {
      const token = readAccessToken();
      if (!token) {
        if (!cancelled) {
          setCustomer(null);
          setStatus("unauthenticated");
        }
        return;
      }

      try {
        const current = await apiRequest<AuthCustomer>("/auth/me");
        if (!cancelled) {
          setCustomer(current);
          setStatus("authenticated");
        }
      } catch {
        if (!cancelled) clearSession();
      }
    }

    void resolveSession();
    return () => {
      cancelled = true;
    };
  }, [clearSession, hydrated]);

  useEffect(() => {
    if (status === "loading") return;
    const isAuthRoute = AUTH_ROUTES.has(pathname);
    if (status === "unauthenticated" && !isAuthRoute) {
      router.replace("/login");
      return;
    }
    if (status === "authenticated" && isAuthRoute) {
      router.replace("/");
    }
  }, [pathname, router, status]);

  const login = useCallback(
    async (phone: string, password: string) => {
      const session = await apiRequest<AuthResponse>("/auth/login", {
        method: "POST",
        body: JSON.stringify({ phone, password }),
      });
      applySession(session);
      router.replace("/");
    },
    [applySession, router],
  );

  const signup = useCallback(
    async (firstName: string, lastName: string, phone: string, password: string) => {
      const session = await apiRequest<AuthResponse>("/auth/signup", {
        method: "POST",
        body: JSON.stringify({ firstName, lastName, phone, password }),
      });
      applySession(session);
      router.replace("/");
    },
    [applySession, router],
  );

  const logout = useCallback(() => {
    clearSession();
    router.replace("/login");
  }, [clearSession, router]);

  const value = useMemo(
    () => ({ status, customer, login, signup, logout }),
    [status, customer, login, signup, logout],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error("useAuth must be used within AuthProvider");
  return value;
}
