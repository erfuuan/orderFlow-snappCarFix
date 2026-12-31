import { cookies } from "next/headers";
import type { ReactNode } from "react";
import { DEFAULT_LOCALE, LOCALE_STORAGE_KEY, isLocale, type Locale } from "@/i18n/config";
import { I18nProvider } from "@/providers/i18n-provider";
import { LocalizedToaster } from "@/providers/localized-toaster";

export async function LocaleBoundary({ children }: { children: ReactNode }) {
  const stored = (await cookies()).get(LOCALE_STORAGE_KEY)?.value;
  const locale: Locale = isLocale(stored) ? stored : DEFAULT_LOCALE;

  return (
    <I18nProvider initialLocale={locale}>
      {children}
      <LocalizedToaster />
    </I18nProvider>
  );
}
