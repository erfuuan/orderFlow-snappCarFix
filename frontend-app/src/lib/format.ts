import { intlLocale } from "@/i18n/config";
import { getLocale } from "@/i18n/locale";

function dateLocale(locale = getLocale()) {
  return {
    locale: intlLocale(locale),
    calendar: locale === "fa" ? "persian" : "gregory",
  } as const;
}

export function formatDateTime(value: string | null | undefined, locale = getLocale()): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const resolved = dateLocale(locale);
  return new Intl.DateTimeFormat(resolved.locale, {
    calendar: resolved.calendar,
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

export function formatDate(value: string | null | undefined, locale = getLocale()): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const resolved = dateLocale(locale);
  return new Intl.DateTimeFormat(resolved.locale, { calendar: resolved.calendar, dateStyle: "medium" }).format(date);
}

export function customerDisplayName(customer: { firstName: string; lastName: string }): string {
  return `${customer.firstName} ${customer.lastName}`.trim();
}
