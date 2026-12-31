"use client";

import { NextIntlClientProvider } from "next-intl";
import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import en from "../../messages/en.json";
import fa from "../../messages/fa.json";
import { DEFAULT_LOCALE, type Locale } from "@/i18n/config";
import {
  applyDocumentLocale,
  getAppHydrated,
  getServerAppHydrated,
  persistLocale,
  readStoredLocale,
  setCurrentLocale,
  subscribeAppHydrated,
  subscribeLocale,
} from "@/i18n/locale";

type I18nContextValue = {
  locale: Locale;
  setLocale: (locale: Locale) => void;
};

const I18nContext = createContext<I18nContextValue | null>(null);

const messagesByLocale = { fa, en } as const;

export function I18nProvider({
  children,
  initialLocale = DEFAULT_LOCALE,
}: {
  children: ReactNode;
  initialLocale?: Locale;
}) {
  const hydrated = useSyncExternalStore(subscribeAppHydrated, getAppHydrated, getServerAppHydrated);
  const storedLocale = useSyncExternalStore(subscribeLocale, readStoredLocale, () => initialLocale);
  const locale = hydrated ? storedLocale : initialLocale;
  setCurrentLocale(locale);

  const setLocale = useCallback((next: Locale) => {
    persistLocale(next);
    setCurrentLocale(next);
    applyDocumentLocale(next);
  }, []);

  const messages = messagesByLocale[locale];

  useLayoutEffect(() => {
    applyDocumentLocale(locale);
  }, [locale]);

  const value = useMemo(() => ({ locale, setLocale }), [locale, setLocale]);

  return (
    <I18nContext.Provider value={value}>
      <NextIntlClientProvider locale={locale} messages={messages} timeZone="Asia/Tehran">
        {children}
      </NextIntlClientProvider>
    </I18nContext.Provider>
  );
}

export function useI18n() {
  const context = useContext(I18nContext);
  if (!context) {
    throw new Error("useI18n must be used within I18nProvider");
  }
  return context;
}
