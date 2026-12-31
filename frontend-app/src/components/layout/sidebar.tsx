"use client";

import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import { LogOut, PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen } from "lucide-react";
import { NAV_ITEMS } from "@/components/layout/nav";
import { Button } from "@/components/ui/button";
import { localeDir } from "@/i18n/config";
import { customerDisplayName } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useI18n } from "@/providers/i18n-provider";
import { useAuth } from "@/providers/auth-provider";

export function Sidebar({
  collapsed,
  onToggle,
  mobileOpen,
  onMobileClose,
}: {
  collapsed: boolean;
  onToggle: () => void;
  mobileOpen: boolean;
  onMobileClose: () => void;
}) {
  const pathname = usePathname();
  const tNav = useTranslations("nav");
  const t = useTranslations("common");
  const { locale } = useI18n();
  const { customer, logout } = useAuth();
  const rtl = localeDir(locale) === "rtl";
  const CollapseIcon = collapsed ? (rtl ? PanelRightOpen : PanelLeftOpen) : rtl ? PanelRightClose : PanelLeftClose;

  return (
    <>
      <div
        className={cn("fixed inset-0 z-30 bg-black/30 lg:hidden", mobileOpen ? "block" : "hidden")}
        onClick={onMobileClose}
      />
      <aside
        className={cn(
          "fixed inset-y-0 start-0 z-40 flex flex-col border-e border-border bg-sidebar text-sidebar-foreground transition-all",
          collapsed ? "w-[84px]" : "w-72",
          mobileOpen ? "translate-x-0" : "max-lg:ltr:-translate-x-full max-lg:rtl:translate-x-full lg:translate-x-0",
        )}
      >
        <div className="flex items-center justify-between gap-3 px-4 py-5">
          <div className="flex items-center gap-3 overflow-hidden">
            <Image
              src={collapsed ? "/snapp-carfix-icon.png" : "/snapp-carfix-wordmark.png"}
              alt={t("logoAlt")}
              width={collapsed ? 40 : 76}
              height={40}
              className={collapsed ? "h-10 w-10 rounded-lg object-contain" : "h-10 w-auto object-contain"}
            />
          </div>
          <Button
            variant="ghost"
            size="icon"
            className="hidden lg:inline-flex"
            onClick={onToggle}
            aria-label={collapsed ? t("expandMenu") : t("collapseMenu")}
          >
            <CollapseIcon className="h-4 w-4" />
          </Button>
        </div>
        <nav className="flex-1 space-y-1 overflow-y-auto px-3 pb-4">
          {NAV_ITEMS.map((item) => {
            const active = item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);
            const Icon = item.icon;
            const label = tNav(item.key);
            return (
              <Link
                key={item.href}
                href={item.href}
                onClick={onMobileClose}
                className={cn(
                  "flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm transition-colors",
                  active ? "bg-primary-light font-medium text-primary-dark" : "text-muted-foreground hover:bg-muted hover:text-foreground",
                  collapsed && "justify-center px-0",
                )}
                title={label}
              >
                <Icon className="h-4 w-4 shrink-0" />
                {!collapsed ? <span>{label}</span> : null}
              </Link>
            );
          })}
        </nav>
        <div className="border-t border-border px-4 py-4 text-sm">
          {!collapsed ? (
            <>
              <p className="truncate font-medium">{customer ? customerDisplayName(customer) : t("admin")}</p>
              <p className="truncate text-xs text-muted-foreground ltr">{customer?.phone}</p>
            </>
          ) : null}
          <Button
            variant="ghost"
            className={cn("mt-2 w-full justify-start gap-2 px-2", collapsed && "justify-center px-0")}
            onClick={logout}
            aria-label={t("logout")}
          >
            <LogOut className="h-4 w-4" />
            {!collapsed ? <span>{t("logout")}</span> : null}
          </Button>
        </div>
      </aside>
    </>
  );
}
