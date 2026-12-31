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

export function formatTime(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(intlLocale(getLocale()), { timeStyle: "short" }).format(date);
}

export function formatRelative(value: string | number | Date | null | undefined): string {
  if (value == null || value === "") return "—";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  const diffMs = date.getTime() - Date.now();
  const abs = Math.abs(diffMs);
  const rtf = new Intl.RelativeTimeFormat(intlLocale(getLocale()), { numeric: "auto" });
  const divisions: Array<[Intl.RelativeTimeFormatUnit, number]> = [
    ["year", 1000 * 60 * 60 * 24 * 365],
    ["month", 1000 * 60 * 60 * 24 * 30],
    ["day", 1000 * 60 * 60 * 24],
    ["hour", 1000 * 60 * 60],
    ["minute", 1000 * 60],
    ["second", 1000],
  ];
  for (const [unit, ms] of divisions) {
    if (abs >= ms || unit === "second") {
      return rtf.format(Math.round(diffMs / ms), unit);
    }
  }
  return formatDateTime(date.toISOString());
}

export function customerDisplayName(customer: { firstName: string; lastName: string }): string {
  return `${customer.firstName} ${customer.lastName}`.trim();
}

export function shortId(id: string | null | undefined, size = 8): string {
  if (!id) return "—";
  return id.length <= size ? id : id.slice(0, size);
}

export function toIsoDateInput(value: Date): string {
  return value.toISOString().slice(0, 10);
}
