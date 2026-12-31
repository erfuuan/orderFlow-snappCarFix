"use client";

import { Languages } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useI18n } from "@/providers/i18n-provider";

export function LanguageSwitcher({ className }: { className?: string }) {
  const t = useTranslations("common");
  const { locale, setLocale } = useI18n();
  const nextLocale = locale === "fa" ? "en" : "fa";

  return (
    <Button
      variant="ghost"
      size="sm"
      className={cn("gap-1.5 px-2", className)}
      onClick={() => setLocale(nextLocale)}
      aria-label={t("switchLanguage")}
    >
      <Languages className="h-4 w-4" />
      <span className="text-xs font-medium">{nextLocale === "en" ? "EN" : "فا"}</span>
    </Button>
  );
}
