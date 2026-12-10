// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { applyTheme, currentTheme, nextTheme, parseTheme, readStoredTheme, resolveTheme, safeStorage, storeTheme, THEME_INIT_SCRIPT, THEME_KEY } from "./theme";

afterEach(() => {
  document.documentElement.removeAttribute("data-theme");
  document.documentElement.style.colorScheme = "";
  vi.restoreAllMocks();
});

describe("which theme to show", () => {
  it("follows the system setting when nothing was chosen", () => {
    expect(resolveTheme(null, true)).toBe("dark");
    expect(resolveTheme(null, false)).toBe("light");
    expect(resolveTheme(undefined, true)).toBe("dark");
  });

  it("a saved choice overrides the system, both ways", () => {
    expect(resolveTheme("light", true)).toBe("light");
    expect(resolveTheme("dark", false)).toBe("dark");
  });

  it("ignores junk in storage", () => {
    for (const junk of ["", "blue", "DARK", 1, {}, "undefined"]) expect(resolveTheme(junk, false)).toBe("light");
    expect(parseTheme("dark")).toBe("dark");
    expect(parseTheme("x")).toBeNull();
  });

  it("toggles between the two", () => {
    expect(nextTheme("light")).toBe("dark");
    expect(nextTheme("dark")).toBe("light");
  });
});

describe("storage that is blocked or broken", () => {
  it("reading survives a getItem that throws, and a missing storage", () => {
    expect(readStoredTheme({ getItem: () => { throw new Error("SecurityError"); } })).toBeNull();
    expect(readStoredTheme(null)).toBeNull();
    expect(readStoredTheme({ getItem: () => "dark" })).toBe("dark");
    expect(readStoredTheme({ getItem: () => "purple" })).toBeNull();
  });

  it("writing reports failure instead of throwing", () => {
    expect(storeTheme("dark", { setItem: () => { throw new Error("QuotaExceededError"); } })).toBe(false);
    expect(storeTheme("dark", null)).toBe(false);
    const calls: string[][] = [];
    expect(storeTheme("light", { setItem: (k, v) => void calls.push([k, v]) })).toBe(true);
    expect(calls).toEqual([[THEME_KEY, "light"]]);
  });

  it("even touching window.localStorage can throw (blocked site data): safeStorage returns undefined", () => {
    vi.spyOn(window, "localStorage", "get").mockImplementation(() => { throw new Error("SecurityError"); });
    expect(safeStorage()).toBeUndefined();
    expect(readStoredTheme()).toBeNull();
    expect(storeTheme("dark")).toBe(false);
  });
});

describe("applying a theme", () => {
  it("sets data-theme and color-scheme on <html> (native controls and scrollbars follow)", () => {
    applyTheme(document, "dark");
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    expect(document.documentElement.style.colorScheme).toBe("dark");
    expect(currentTheme()).toBe("dark");
    applyTheme(document, "light");
    expect(currentTheme()).toBe("light");
    expect(document.documentElement.style.colorScheme).toBe("light");
  });
  it("reports no theme before one is applied", () => {
    expect(currentTheme()).toBeNull();
  });
});

describe("the inline script that runs before first paint (no flash)", () => {
  /** Runs the script exactly as the browser would: synchronously, with the given storage and media query. */
  function run(opts: { stored?: string | null; systemDark?: boolean; storageThrows?: boolean; noMatchMedia?: boolean }) {
    document.documentElement.removeAttribute("data-theme");
    vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
      if (opts.storageThrows) throw new Error("SecurityError");
      return { getItem: (k: string) => (k === THEME_KEY ? (opts.stored ?? null) : null) } as Storage;
    });
    (window as unknown as { matchMedia?: unknown }).matchMedia = opts.noMatchMedia ? undefined : (q: string) => ({ matches: q.includes("dark") && Boolean(opts.systemDark) });
    new Function(THEME_INIT_SCRIPT)();
    return document.documentElement.getAttribute("data-theme");
  }

  it("agrees with resolveTheme for every combination of saved choice and system setting", () => {
    for (const stored of [null, "light", "dark", "junk"]) {
      for (const systemDark of [true, false]) {
        expect(run({ stored, systemDark }), `stored=${stored} systemDark=${systemDark}`).toBe(resolveTheme(stored, systemDark));
      }
    }
  });

  it("sets the theme during the script itself, so it is in place before the first paint", () => {
    expect(run({ systemDark: true })).toBe("dark");
    expect(document.documentElement.style.colorScheme).toBe("dark");
  });

  it("still works when storage is blocked: it follows the system", () => {
    expect(run({ storageThrows: true, systemDark: true })).toBe("dark");
    expect(run({ storageThrows: true, systemDark: false })).toBe("light");
  });

  it("falls back to light when there is no matchMedia at all", () => {
    expect(run({ noMatchMedia: true })).toBe("light");
  });

  it("never throws, whatever the browser does", () => {
    expect(() => run({ storageThrows: true, noMatchMedia: true })).not.toThrow();
  });
});
