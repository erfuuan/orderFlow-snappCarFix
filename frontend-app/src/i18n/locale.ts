import {
  DEFAULT_LOCALE,
  LOCALE_STORAGE_KEY,
  isLocale,
  localeDir,
  type Locale,
} from "@/i18n/config";

export const LOCALE_CHANGE_EVENT = "orderflow-locale";
export const LOCALE_COOKIE_MAX_AGE = 60 * 60 * 24 * 365;

let currentLocale: Locale = DEFAULT_LOCALE;
let appHydrated = false;
const hydratedListeners = new Set<() => void>();

export function getLocale(): Locale {
  return currentLocale;
}

export function setCurrentLocale(locale: Locale): void {
  currentLocale = locale;
}

function readCookieLocale(): Locale | null {
  if (typeof document === "undefined") return null;
  const match = document.cookie.match(new RegExp(`(?:^|; )${LOCALE_STORAGE_KEY}=([^;]*)`));
  const value = match ? decodeURIComponent(match[1]) : null;
  return isLocale(value) ? value : null;
}

export function readStoredLocale(): Locale {
  if (typeof window === "undefined") return DEFAULT_LOCALE;
  const stored = window.localStorage.getItem(LOCALE_STORAGE_KEY);
  if (isLocale(stored)) return stored;
  return readCookieLocale() ?? DEFAULT_LOCALE;
}

export function persistLocale(locale: Locale): void {
  window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
  document.cookie = `${LOCALE_STORAGE_KEY}=${encodeURIComponent(locale)}; path=/; max-age=${LOCALE_COOKIE_MAX_AGE}; SameSite=Lax`;
  window.dispatchEvent(new Event(LOCALE_CHANGE_EVENT));
}

export function subscribeLocale(onStoreChange: () => void): () => void {
  window.addEventListener("storage", onStoreChange);
  window.addEventListener(LOCALE_CHANGE_EVENT, onStoreChange);
  return () => {
    window.removeEventListener("storage", onStoreChange);
    window.removeEventListener(LOCALE_CHANGE_EVENT, onStoreChange);
  };
}

export function subscribeAppHydrated(onStoreChange: () => void): () => void {
  hydratedListeners.add(onStoreChange);
  return () => {
    hydratedListeners.delete(onStoreChange);
  };
}

export function getAppHydrated(): boolean {
  return appHydrated;
}

export function getServerAppHydrated(): boolean {
  return false;
}

export function markAppHydrated(): void {
  if (appHydrated) return;
  appHydrated = true;
  hydratedListeners.forEach((listener) => listener());
}

export function applyDocumentLocale(locale: Locale): void {
  const root = document.documentElement;
  root.lang = locale;
  root.dir = localeDir(locale);
}

export const localeInitScript = `(function(){try{var k=${JSON.stringify(LOCALE_STORAGE_KEY)};var l=localStorage.getItem(k);if(l!=="en"&&l!=="fa"){var m=document.cookie.match(/(?:^|; )${LOCALE_STORAGE_KEY}=([^;]*)/);l=m?decodeURIComponent(m[1]):${JSON.stringify(DEFAULT_LOCALE)};}if(l!=="en"&&l!=="fa")l=${JSON.stringify(DEFAULT_LOCALE)};localStorage.setItem(k,l);document.cookie=k+"="+encodeURIComponent(l)+"; path=/; max-age=${LOCALE_COOKIE_MAX_AGE}; SameSite=Lax";var d=document.documentElement;d.lang=l;d.dir=l==="fa"?"rtl":"ltr";}catch(e){}})();`;
