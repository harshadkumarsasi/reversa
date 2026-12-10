"use client";

import { useSyncExternalStore } from "react";
import { currentTheme, type Theme } from "./theme";

/** Watches the data-theme attribute on <html>, which the inline script, the toggle and the system-change listener all write. */
function subscribe(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  return () => observer.disconnect();
}

/**
 * The theme in effect, or null on the server and during hydration. Returning null there (instead of guessing) is what keeps
 * hydration free of mismatches: the first client render matches the server's, then React re-renders with the real value.
 */
export function useTheme(): Theme | null {
  return useSyncExternalStore(subscribe, () => currentTheme(), () => null);
}
