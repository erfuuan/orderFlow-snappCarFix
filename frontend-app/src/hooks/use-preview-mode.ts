"use client";

import { useEffect, useState } from "react";
import { readPreviewMode, writePreviewMode } from "@/lib/preview-mode";

export function usePreviewMode() {
  const [enabled, setEnabled] = useState(false);

  useEffect(() => {
    const sync = () => setEnabled(readPreviewMode());
    sync();
    window.addEventListener("orderflow-preview-mode", sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener("orderflow-preview-mode", sync);
      window.removeEventListener("storage", sync);
    };
  }, []);

  return {
    enabled,
    setEnabled: (value: boolean) => {
      writePreviewMode(value);
      setEnabled(value);
    },
  };
}
