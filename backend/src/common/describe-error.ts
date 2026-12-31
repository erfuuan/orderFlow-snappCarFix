/** Connection failures often carry an empty message, so fall back to the error code. */
export function describeError(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const { code } = error as NodeJS.ErrnoException;
  const message = error.message.trim().replace(/\s+/g, ' ');
  if (code && !message.includes(code)) return `${code} ${message}`.trim();
  return message || error.name;
}
