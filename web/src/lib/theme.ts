/**
 * Light and dark theme logic, kept free of React so it can be tested.
 *
 * Rules:
 *  1. With no saved choice, follow the visitor's system setting (prefers-color-scheme).
 *  2. A manual choice overrides the system and is saved in localStorage. Storage can be blocked (private mode, strict
 *     settings): every read and write is wrapped, and the page works without it (the choice then lasts until reload).
 *  3. The theme is set by a tiny inline script BEFORE first paint (THEME_INIT_SCRIPT), so there is no flash of the wrong
 *     theme. The server cannot know the theme, so <html> carries suppressHydrationWarning and nothing in the React tree
 *     depends on the theme during hydration (the toggle reads it only after mount).
 */
export type Theme = "light" | "dark";
export const THEME_KEY = "reversa:theme";

export const parseTheme = (v: unknown): Theme | null => (v === "light" || v === "dark" ? v : null);

/** The theme to show: the saved choice if there is one, otherwise the system setting. */
export const resolveTheme = (stored: unknown, systemDark: boolean): Theme => parseTheme(stored) ?? (systemDark ? "dark" : "light");

export const nextTheme = (current: Theme): Theme => (current === "dark" ? "light" : "dark");

/** localStorage, or undefined when the browser blocks it (reading the property itself can throw). */
export function safeStorage(): Storage | undefined {
  try {
    return typeof window === "undefined" ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
}

/** Pass `null` for "no storage available". (Leaving the argument out means the browser's localStorage.) */
export function readStoredTheme(storage: Pick<Storage, "getItem"> | null | undefined = safeStorage()): Theme | null {
  try {
    return storage ? parseTheme(storage.getItem(THEME_KEY)) : null;
  } catch {
    return null;
  }
}

/** Returns false when the choice could not be saved (it still applies for this page view). */
export function storeTheme(theme: Theme, storage: Pick<Storage, "setItem"> | null | undefined = safeStorage()): boolean {
  try {
    if (!storage) return false;
    storage.setItem(THEME_KEY, theme);
    return true;
  } catch {
    return false;
  }
}

/** Puts the theme on <html>: the data-theme attribute the stylesheet reads, and color-scheme for native controls and scrollbars. */
export function applyTheme(doc: Document, theme: Theme): void {
  doc.documentElement.setAttribute("data-theme", theme);
  doc.documentElement.style.colorScheme = theme;
}

export const currentTheme = (doc: Document = document): Theme | null => parseTheme(doc.documentElement.getAttribute("data-theme"));

/**
 * The inline script that runs before first paint. It repeats resolveTheme in plain ES5 (it cannot import anything), and
 * a test runs it against the same cases as resolveTheme so the two cannot drift apart.
 */
export const THEME_INIT_SCRIPT = `(function(){try{var t=null;try{t=window.localStorage.getItem(${JSON.stringify(THEME_KEY)})}catch(e){}if(t!=="light"&&t!=="dark"){t=window.matchMedia&&window.matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light"}var d=document.documentElement;d.setAttribute("data-theme",t);d.style.colorScheme=t}catch(e){}})();`;
