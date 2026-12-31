const PERSIAN_DIGITS = '۰۱۲۳۴۵۶۷۸۹';
const ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';

export function toLatinDigits(value: string): string {
  return value.replace(/[۰-۹٠-٩]/g, (digit) => {
    const persian = PERSIAN_DIGITS.indexOf(digit);
    if (persian >= 0) return String(persian);
    const arabic = ARABIC_DIGITS.indexOf(digit);
    return arabic >= 0 ? String(arabic) : digit;
  });
}

export function normalizePhone(phone: string | undefined | null): string | null {
  if (phone === undefined || phone === null) return null;
  const trimmed = toLatinDigits(phone).trim();
  if (!trimmed) return null;
  const compact = trimmed.replace(/[\s()-]/g, '');
  return compact || null;
}

export function normalizeName(name: string): string {
  return name.trim().replace(/\s+/g, ' ');
}

export function customerDisplayName(firstName: string, lastName: string): string {
  return `${firstName} ${lastName}`.trim();
}
