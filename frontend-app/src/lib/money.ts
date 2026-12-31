import { intlLocale } from "@/i18n/config";
import { getLocale } from "@/i18n/locale";
import { tStatic } from "@/i18n/translate";

const PERSIAN_DIGITS = ["۰", "۱", "۲", "۳", "۴", "۵", "۶", "۷", "۸", "۹"] as const;

export function toLatinDigits(value: string): string {
  return value.replace(/[۰-۹]/g, (digit) => String(PERSIAN_DIGITS.indexOf(digit as (typeof PERSIAN_DIGITS)[number])));
}

export function assertMoney(value: string): string {
  const normalized = toLatinDigits(value).replace(/[,\s]/g, "");
  if (!/^-?\d+$/.test(normalized)) {
    throw new Error(tStatic("errors.invalidMoney"));
  }
  return BigInt(normalized).toString();
}

export function addMoney(left: string, right: string): string {
  return (BigInt(left) + BigInt(right)).toString();
}

export function multiplyMoney(price: string, quantity: number): string {
  return (BigInt(price) * BigInt(quantity)).toString();
}

export function compareMoney(left: string, right: string): number {
  const delta = BigInt(left) - BigInt(right);
  if (delta === 0n) return 0;
  return delta > 0n ? 1 : -1;
}

function numberLocale() {
  return intlLocale(getLocale());
}

export function formatMoney(value: string | null | undefined): string {
  if (value == null || value === "") return "—";
  try {
    const amount = BigInt(value);
    const formatted = new Intl.NumberFormat(numberLocale()).format(amount);
    return `${formatted} ${tStatic("common.currency")}`;
  } catch {
    return value;
  }
}

export function formatNumber(value: number | string | null | undefined): string {
  if (value == null || value === "") return "—";
  if (typeof value === "string" && /^-?\d+$/.test(value) && value.length > 15) {
    return new Intl.NumberFormat(numberLocale()).format(BigInt(value));
  }
  const numeric = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(numeric)) return String(value);
  return new Intl.NumberFormat(numberLocale()).format(numeric);
}

export function formatPercent(value: number | null | undefined, fractionDigits = 1): string {
  if (value == null || !Number.isFinite(value)) return "—";
  const formatted = new Intl.NumberFormat(numberLocale(), {
    maximumFractionDigits: fractionDigits,
    minimumFractionDigits: 0,
  }).format(value);
  return getLocale() === "fa" ? `${formatted}٪` : `${formatted}%`;
}
