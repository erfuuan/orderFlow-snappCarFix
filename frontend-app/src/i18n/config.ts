export const LOCALES = ["fa", "en"] as const;

export type Locale = (typeof LOCALES)[number];

export const DEFAULT_LOCALE: Locale = "fa";

export const LOCALE_STORAGE_KEY = "orderflow.locale";

export function isLocale(value: string | null | undefined): value is Locale {
  return value === "fa" || value === "en";
}

export function localeDir(locale: Locale): "rtl" | "ltr" {
  return locale === "fa" ? "rtl" : "ltr";
}

export function intlLocale(locale: Locale): string {
  return locale === "fa" ? "fa-IR" : "en-US";
}
