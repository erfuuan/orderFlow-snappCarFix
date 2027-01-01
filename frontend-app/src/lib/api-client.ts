import { getLocale } from "@/i18n/locale";
import { tStatic } from "@/i18n/translate";
import { clearAccessToken, readAccessToken } from "@/lib/auth-storage";

export class ApiError extends Error {
  readonly status: number;
  readonly body: unknown;
  readonly missingEndpoint: boolean;

  constructor(message: string, status: number, body: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.body = body;
    this.missingEndpoint = status === 404;
  }
}

function getApiBaseUrl(): string {
  return process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:3000/api/v1";
}

function extractMessage(body: unknown, fallback: string): string {
  if (!body || typeof body !== "object") return fallback;
  const record = body as Record<string, unknown>;
  if (typeof record.message === "string") return record.message;
  if (Array.isArray(record.message)) return record.message.map(String).join(getLocale() === "fa" ? "، " : ", ");
  if (typeof record.error === "string") return record.error;
  return fallback;
}

export async function apiRequest<T>(
  path: string,
  init: RequestInit & { idempotencyKey?: string } = {},
): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("Accept", "application/json");
  if (init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  if (init.idempotencyKey) {
    headers.set("Idempotency-Key", init.idempotencyKey);
  }
  const accessToken = readAccessToken();
  if (accessToken && !headers.has("Authorization")) {
    headers.set("Authorization", `Bearer ${accessToken}`);
  }

  const response = await fetch(`${getApiBaseUrl()}${path}`, {
    ...init,
    headers,
  });

  const text = await response.text();
  const body = text ? safeJson(text) : null;

  if (!response.ok) {
    if (response.status === 401 && typeof window !== "undefined" && !isAuthFormPath(path)) {
      clearAccessToken();
      if (
        !window.location.pathname.startsWith("/login") &&
        !window.location.pathname.startsWith("/signup") &&
        !window.location.pathname.startsWith("/forgot-password")
      ) {
        window.location.replace("/login");
      }
    }
    throw new ApiError(extractMessage(body, tStatic("errors.requestFailed", { status: response.status })), response.status, body);
  }

  return body as T;
}

export async function apiRequestAllowing<T>(path: string, allowed: number[], init: RequestInit = {}): Promise<T> {
  try {
    return await apiRequest<T>(path, init);
  } catch (error) {
    if (error instanceof ApiError && allowed.includes(error.status) && error.body) {
      return error.body as T;
    }
    throw error;
  }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

export function toQuery(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") search.set(key, String(value));
  }
  const query = search.toString();
  return query ? `?${query}` : "";
}

const KNOWN_ERRORS: Record<string, string> = {
  "Product not found": "errors.productNotFound",
  "Inventory not found": "errors.inventoryNotFound",
  "Order not found": "errors.orderNotFound",
  "Customer not found": "errors.customerNotFound",
  "At least one item is required": "errors.itemRequired",
  "This order cannot be retried": "errors.orderNotRetryable",
  "Item not found": "errors.itemNotFound",
  "This item cannot be retried": "errors.itemNotRetryable",
  "This order cannot be cancelled": "errors.orderNotCancellable",
  "Subscription not found": "errors.subscriptionNotFound",
  "Invalid monetary value": "errors.invalidMoney",
  "Invalid phone or password": "errors.invalidCredentials",
  "A customer with this phone already exists": "errors.phoneTaken",
  "Authentication required": "errors.authenticationRequired",
  "Too many login requests": "errors.tooManyRequests",
  "Too many signup requests": "errors.tooManyRequests",
  "Too many forgot-password requests": "errors.tooManyRequests",
  "Too many reset-password requests": "errors.tooManyRequests",
  "Invalid or expired OTP": "errors.invalidOtp",
  "Password reset is temporarily unavailable": "errors.passwordResetUnavailable",
};

function isAuthFormPath(path: string): boolean {
  return path === "/auth/login" || path === "/auth/signup" || path === "/auth/forgot-password" || path === "/auth/reset-password";
}

export function getErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.missingEndpoint) {
      return tStatic("errors.missingEndpoint");
    }
    return KNOWN_ERRORS[error.message] ? tStatic(KNOWN_ERRORS[error.message]) : error.message;
  }
  if (error instanceof Error) {
    return KNOWN_ERRORS[error.message] ? tStatic(KNOWN_ERRORS[error.message]) : error.message;
  }
  return tStatic("errors.unknown");
}
