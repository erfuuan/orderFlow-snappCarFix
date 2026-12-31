const STORAGE_KEY = "orderflow.previewMode";

export function envPreviewEnabled(): boolean {
  return process.env.NEXT_PUBLIC_PREVIEW_MODE === "true";
}

export function readPreviewMode(): boolean {
  if (typeof window === "undefined") return envPreviewEnabled();
  const stored = window.localStorage.getItem(STORAGE_KEY);
  if (stored === "true") return true;
  if (stored === "false") return false;
  return envPreviewEnabled();
}

export function writePreviewMode(enabled: boolean): void {
  window.localStorage.setItem(STORAGE_KEY, enabled ? "true" : "false");
  window.dispatchEvent(new Event("orderflow-preview-mode"));
}
