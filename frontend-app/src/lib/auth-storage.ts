export const ACCESS_TOKEN_KEY = "orderflow_access_token";

export type AuthCustomer = {
  id: string;
  firstName: string;
  lastName: string;
  phone: string | null;
};

export type AuthResponse = {
  accessToken: string;
  customer: AuthCustomer;
};

export function readAccessToken(): string | null {
  if (typeof window === "undefined") return null;
  return window.localStorage.getItem(ACCESS_TOKEN_KEY);
}

export function writeAccessToken(token: string): void {
  window.localStorage.setItem(ACCESS_TOKEN_KEY, token);
}

export function clearAccessToken(): void {
  if (typeof window === "undefined") return;
  window.localStorage.removeItem(ACCESS_TOKEN_KEY);
}
