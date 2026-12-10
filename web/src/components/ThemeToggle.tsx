"use client";

import { useEffect } from "react";
import { applyTheme, nextTheme, readStoredTheme, resolveTheme, storeTheme } from "@/lib/theme";
import { useTheme } from "@/lib/use-theme";

/**
 * Sun/moon button. The icon is switched by CSS from the data-theme attribute (so it is right from the first paint and can never
 * mismatch); the accessible name is set after mount, because only then does the page know which theme is on.
 */
export function ThemeToggle() {
  const theme = useTheme();

  // With no saved choice, keep following the system setting if it changes while the page is open.
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => {
      if (readStoredTheme() === null) applyTheme(document, resolveTheme(null, mq.matches));
    };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  const label = theme === null ? "Switch color theme" : theme === "dark" ? "Switch to light mode" : "Switch to dark mode";

  return (
    <button
      type="button"
      className="theme-btn"
      aria-label={label}
      title={label}
      onClick={() => {
        const next = nextTheme(theme ?? (document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light"));
        applyTheme(document, next);
        storeTheme(next);
      }}
    >
      <svg className="icon-moon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" />
      </svg>
      <svg className="icon-sun" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="4" />
        <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
      </svg>
    </button>
  );
}
