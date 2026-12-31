"use client";

import { Toaster } from "sonner";
import { localeDir } from "@/i18n/config";
import { useI18n } from "@/providers/i18n-provider";

export function LocalizedToaster() {
  const { locale } = useI18n();
  return <Toaster position="top-center" richColors dir={localeDir(locale)} />;
}
