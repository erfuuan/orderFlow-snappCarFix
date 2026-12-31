/** Exponential backoff with jitter, capped by the configured maximum delay. */
export function calculateRetryDelayMs(
  attempts: number,
  baseDelayMs: number,
  maxDelayMs: number,
  random: () => number = Math.random,
): number {
  const safeAttempts = Math.max(1, attempts);
  const exponentialDelay = Math.min(maxDelayMs, baseDelayMs * 2 ** (safeAttempts - 1));
  return Math.min(maxDelayMs, Math.round(exponentialDelay * (0.5 + random())));
}

export function sanitizeOutboxError(error: unknown, maxLength = 500): string {
  const raw =
    error instanceof Error
      ? error.message.trim() || error.name
      : typeof error === 'string'
        ? error
        : 'Unknown outbox error';
  return raw.replace(/\s+/g, ' ').slice(0, maxLength);
}
