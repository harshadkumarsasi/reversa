// @vitest-environment jsdom
import { act } from "react";
import { createRoot, hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { THEME_KEY } from "@/lib/theme";
import { ThemeToggle } from "./ThemeToggle";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let listeners: ((e: { matches: boolean }) => void)[];
let systemDark: boolean;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  listeners = [];
  systemDark = false;
  window.localStorage.clear();
  (window as unknown as { matchMedia: unknown }).matchMedia = () => ({
    get matches() { return systemDark; },
    addEventListener: (_: string, fn: (e: { matches: boolean }) => void) => listeners.push(fn),
    removeEventListener: (_: string, fn: unknown) => { listeners = listeners.filter((l) => l !== fn); },
  });
});
afterEach(() => {
  document.body.innerHTML = "";
  document.documentElement.removeAttribute("data-theme");
  document.documentElement.style.colorScheme = "";
  vi.restoreAllMocks();
});

const button = () => container.querySelector<HTMLButtonElement>("button.theme-btn")!;

describe("hydration", () => {
  it("hydrates the server's markup with no mismatch warning, whichever theme the inline script chose", async () => {
    for (const theme of ["light", "dark"]) {
      document.documentElement.setAttribute("data-theme", theme); // what THEME_INIT_SCRIPT did before React started
      container.innerHTML = renderToString(<ThemeToggle />); // the server cannot know the theme
      const errors = vi.spyOn(console, "error").mockImplementation(() => {});
      await act(async () => { hydrateRoot(container, <ThemeToggle />); });
      const hydrationProblems = errors.mock.calls.filter((c) => /hydrat|did not match|mismatch/i.test(String(c[0])));
      expect(hydrationProblems, `theme ${theme}`).toEqual([]);
      errors.mockRestore();
      // After mount the accessible name reflects the real theme.
      expect(button().getAttribute("aria-label")).toBe(theme === "dark" ? "Switch to light mode" : "Switch to dark mode");
      container.innerHTML = "";
    }
  });

  it("renders a neutral label on the server (it cannot know the theme)", () => {
    expect(renderToString(<ThemeToggle />)).toContain('aria-label="Switch color theme"');
  });
});

describe("the toggle", () => {
  async function mount() { await act(async () => { createRoot(container).render(<ThemeToggle />); }); }

  it("has the labels 'Switch to dark mode' (in light) and 'Switch to light mode' (in dark)", async () => {
    document.documentElement.setAttribute("data-theme", "light");
    await mount();
    expect(button().getAttribute("aria-label")).toBe("Switch to dark mode");
    await act(async () => { button().click(); });
    expect(button().getAttribute("aria-label")).toBe("Switch to light mode");
  });

  it("a manual choice is applied, sets color-scheme and is saved", async () => {
    document.documentElement.setAttribute("data-theme", "light");
    await mount();
    await act(async () => { button().click(); });
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    expect(document.documentElement.style.colorScheme).toBe("dark");
    expect(window.localStorage.getItem(THEME_KEY)).toBe("dark");
    await act(async () => { button().click(); });
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    expect(window.localStorage.getItem(THEME_KEY)).toBe("light");
  });

  it("still switches when storage is blocked (it just is not remembered)", async () => {
    document.documentElement.setAttribute("data-theme", "light");
    vi.spyOn(window, "localStorage", "get").mockImplementation(() => { throw new Error("SecurityError"); });
    await mount();
    await act(async () => { button().click(); });
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
  });

  it("follows a change of the system setting while nothing has been chosen", async () => {
    document.documentElement.setAttribute("data-theme", "light");
    await mount();
    systemDark = true;
    await act(async () => { listeners.forEach((l) => l({ matches: true })); });
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
  });

  it("ignores the system once the visitor has chosen", async () => {
    document.documentElement.setAttribute("data-theme", "light");
    window.localStorage.setItem(THEME_KEY, "light");
    await mount();
    systemDark = true;
    await act(async () => { listeners.forEach((l) => l({ matches: true })); });
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
  });

  it("is a real button with an accessible name and both icons hidden from screen readers", async () => {
    await mount();
    expect(button().tagName).toBe("BUTTON");
    expect(button().getAttribute("type")).toBe("button");
    for (const svg of Array.from(button().querySelectorAll("svg"))) expect(svg.getAttribute("aria-hidden")).toBe("true");
  });
});
