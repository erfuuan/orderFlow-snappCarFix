"use client";

import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Header } from "@/components/layout/header";
import { NAV_ITEMS } from "@/components/layout/nav";
import { Sidebar } from "@/components/layout/sidebar";
import { markAppHydrated } from "@/i18n/locale";
import { cn } from "@/lib/utils";
import { useI18n } from "@/providers/i18n-provider";
import { useAuth } from "@/providers/auth-provider";

const AUTH_ROUTES = new Set(["/login", "/signup", "/forgot-password"]);

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const tNav = useTranslations("nav");
  const tSubtitle = useTranslations("navSubtitle");
  const tMeta = useTranslations("meta");
  const tCommon = useTranslations("common");
  const { locale } = useI18n();
  const { status } = useAuth();
  const isAuthRoute = AUTH_ROUTES.has(pathname);

  useEffect(() => {
    markAppHydrated();
  }, []);

  useEffect(() => {
    document.title = tMeta("title");
  }, [locale, pathname, tMeta]);

  const current = useMemo(() => {
    return NAV_ITEMS.find((item) => (item.href === "/" ? pathname === "/" : pathname.startsWith(item.href))) ?? NAV_ITEMS[0];
  }, [pathname]);

  if (isAuthRoute) {
    return <>{children}</>;
  }

  if (status !== "authenticated") {
    return (
      <>
        <div className="flex min-h-screen items-center justify-center text-sm text-muted-foreground">{tCommon("loading")}</div>
        <div hidden>{children}</div>
      </>
    );
  }

  return (
    <div className="min-h-screen bg-background">
      <Sidebar
        collapsed={collapsed}
        onToggle={() => setCollapsed((value) => !value)}
        mobileOpen={mobileOpen}
        onMobileClose={() => setMobileOpen(false)}
      />
      <div className={cn("transition-all", collapsed ? "lg:ps-[84px]" : "lg:ps-72")}>
        <Header
          title={tNav(current.key)}
          subtitle={tSubtitle(current.key)}
          onMenu={() => setMobileOpen(true)}
        />
        <main className="px-4 py-6 lg:px-6">{children}</main>
      </div>
    </div>
  );
}
