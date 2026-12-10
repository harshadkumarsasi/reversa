import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * The design tokens (web/src/app/globals.css), checked in both themes:
 *  - the dark theme defines every colour the light theme does, and the "system dark, nothing chosen" fallback matches it exactly;
 *  - every text/background pair meets WCAG AA (4.5:1 for text, 3:1 for the focus ring);
 *  - the status colours stay distinct from each other in both themes;
 *  - no hard-coded colour is left in the stylesheet or in components (only inside the token blocks).
 */
const SRC = fileURLToPath(new URL("..", import.meta.url));
const css = readFileSync(join(SRC, "app/globals.css"), "utf8");

function block(start: string): string {
  const i = css.indexOf(start);
  if (i < 0) throw new Error(`block not found: ${start}`);
  let depth = 0;
  for (let j = css.indexOf("{", i); j < css.length; j++) {
    if (css[j] === "{") depth++;
    if (css[j] === "}" && --depth === 0) return css.slice(css.indexOf("{", i) + 1, j);
  }
  throw new Error("unbalanced braces");
}
const tokens = (body: string): Record<string, string> => Object.fromEntries([...body.matchAll(/^\s*(--[\w-]+):\s*([^;]+);/gm)].map((m) => [m[1], m[2].trim()]));

const LIGHT = tokens(block(":root {"));
const DARK = tokens(block(':root[data-theme="dark"] {'));
const MEDIA = tokens(block(":root:not([data-theme]) {"));

const isColour = (v: string) => /^#[0-9a-f]{3,8}$/i.test(v) || /^rgba?\(/.test(v);
const colourTokens = (t: Record<string, string>) => Object.keys(t).filter((k) => isColour(t[k]));

function rgb(hex: string): [number, number, number] {
  const h = hex.replace("#", "");
  const f = h.length === 3 ? h.split("").map((c) => c + c).join("") : h;
  return [0, 2, 4].map((i) => parseInt(f.slice(i, i + 2), 16)) as [number, number, number];
}
function luminance(hex: string) {
  const [r, g, b] = rgb(hex).map((c) => { const x = c / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrast = (a: string, b: string) => { const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
function hue(hex: string) {
  const [r, g, b] = rgb(hex).map((c) => c / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  if (d === 0) return 0;
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (h * 60 + 360) % 360;
}

describe("both themes are complete", () => {
  it("parses the three token blocks", () => {
    expect(Object.keys(LIGHT).length).toBeGreaterThan(50);
    expect(Object.keys(DARK).length).toBeGreaterThan(40);
  });

  it("dark defines every colour token that light does", () => {
    const missing = colourTokens(LIGHT).filter((k) => !(k in DARK));
    expect(missing).toEqual([]);
  });

  it("the system-dark fallback (no choice made yet) is identical to the dark theme", () => {
    expect(MEDIA).toEqual(Object.fromEntries(Object.entries(DARK)));
  });

  it("sets color-scheme in both, so native controls and scrollbars match", () => {
    const scheme = (body: string) => /color-scheme:\s*(\w+);/.exec(body)?.[1];
    expect(scheme(block(":root {"))).toBe("light");
    expect(scheme(block(':root[data-theme="dark"] {'))).toBe("dark");
    expect(scheme(block(":root:not([data-theme]) {"))).toBe("dark");
  });

  it("dark is a designed palette, not an inversion: surfaces get lighter layer by layer", () => {
    const l = (t: string) => luminance(DARK[t]);
    expect(l("--bg")).toBeLessThan(l("--surface"));
    expect(l("--surface")).toBeLessThan(l("--surface-2"));
    expect(l("--text")).toBeGreaterThan(l("--text-muted"));
    expect(DARK["--brand"]).not.toBe(LIGHT["--brand"]); // accent adjusted for dark
  });
});

describe("contrast (WCAG AA) in both themes", () => {
  const TEXT_PAIRS: [string, string][] = [
    ["--text", "--surface"], ["--text", "--bg"], ["--text", "--surface-2"], ["--text-2", "--surface"],
    ["--text-muted", "--surface"], ["--text-muted", "--bg"], ["--text-muted", "--surface-2"],
    ["--text-faint", "--surface"], ["--text-faint", "--bg"], ["--text-faint", "--surface-2"],
    ["--brand-text", "--surface"], ["--brand-text", "--bg"], ["--brand-text", "--surface-2"], ["--brand-text", "--brand-soft"],
    ["--on-brand", "--brand"], ["--on-brand", "--brand-hover"], ["--brand-ink", "--brand-soft"],
    ["--good", "--good-bg"], ["--good", "--surface"], ["--warn", "--warn-bg"], ["--warn", "--surface"],
    ["--bad", "--bad-bg"], ["--bad", "--surface"], ["--info", "--info-bg"], ["--info", "--surface"],
    ["--on-warn-solid", "--warn-solid"], ["--on-bad-solid", "--bad-solid"], ["--on-bad-solid", "--bad-solid-hover"],
    ["--code-text", "--code-bg"], ["--toast-text", "--toast-bg"], ["--toast-muted", "--toast-bg"], ["--toast-link", "--toast-bg"],
    ["--toast-ok-ink", "--toast-ok"], ["--toast-err-ink", "--toast-err"], ["--toast-warn-ink", "--toast-warn"],
    ["--text", "--input-bg"],
  ];
  for (const [name, t] of [["light", LIGHT], ["dark", DARK]] as const) {
    it(`every text pair is at least 4.5:1 in ${name}`, () => {
      const failures = TEXT_PAIRS.filter(([fg, bg]) => contrast(t[fg], t[bg]) < 4.5).map(([fg, bg]) => `${fg} on ${bg} = ${contrast(t[fg], t[bg]).toFixed(2)}`);
      expect(failures).toEqual([]);
    });
    it(`the focus ring is at least 3:1 against the page and cards in ${name}`, () => {
      for (const bg of ["--bg", "--surface", "--surface-2"]) expect(contrast(t["--focus"], t[bg]), bg).toBeGreaterThanOrEqual(3);
    });
    it(`status backgrounds and borders are visible against the card in ${name}`, () => {
      for (const s of ["good", "warn", "bad", "info"]) expect(contrast(t[`--${s}-line`], t["--surface"]), s).toBeGreaterThan(1.15);
    });
  }
});

describe("status colours stay distinct and recognisable in both themes", () => {
  // Held and Approved and Blocked are green; Ready to release and Escalated are amber; Refunded is blue; Denied is red; Settled is neutral.
  for (const [name, t] of [["light", LIGHT], ["dark", DARK]] as const) {
    it(`green, amber, red and blue are at least 25 degrees apart in hue in ${name}`, () => {
      const h = { good: hue(t["--good"]), warn: hue(t["--warn"]), bad: hue(t["--bad"]), info: hue(t["--info"]) };
      const names = Object.keys(h) as (keyof typeof h)[];
      for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) {
        const d = Math.abs(h[names[i]] - h[names[j]]);
        expect(Math.min(d, 360 - d), `${names[i]} vs ${names[j]}`).toBeGreaterThanOrEqual(25);
      }
      expect(h.good).toBeGreaterThan(100); expect(h.good).toBeLessThan(180);    // green
      expect(h.warn).toBeGreaterThan(20); expect(h.warn).toBeLessThan(55);      // amber
      expect(h.info).toBeGreaterThan(200); expect(h.info).toBeLessThan(250);    // blue
      expect(h.bad < 15 || h.bad > 345).toBe(true);                             // red
    });
    it(`the settled (neutral) pill is grey, not a status colour, in ${name}`, () => {
      const [r, g, b] = rgb(t["--text-2"]);
      expect(Math.max(r, g, b) - Math.min(r, g, b)).toBeLessThan(40);
    });
  }
});

describe("no hard-coded colours outside the token blocks", () => {
  const stripTokenBlocks = (s: string) => s.replace(block(":root {"), "").replace(block(':root[data-theme="dark"] {'), "").replace(block(":root:not([data-theme]) {"), "");
  // A colour literal: #rgb, #rrggbb or #rrggbbaa (not something like "#F96C-38E1", a receipt ID), or rgb()/rgba()/hsl().
  const COLOUR = /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3})(?![\w-])|rgba?\(|hsla?\(/;

  it("the stylesheet uses only tokens (the three token blocks aside)", () => {
    const rest = stripTokenBlocks(css).split("\n").filter((l) => COLOUR.test(l.replace(/\/\*.*?\*\//g, "")));
    expect(rest).toEqual([]);
  });

  it("components use var(--token), not literal colours", () => {
    // Image files drawn by the framework cannot read CSS variables, and the root error page carries its own stylesheet by design.
    const EXEMPT = ["app/opengraph-image.tsx", "app/twitter-image.tsx", "app/apple-icon.tsx", "app/global-error.tsx", "app/layout.tsx", "app/providers.tsx"];
    const walk = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
    const offenders = walk(SRC)
      .filter((f) => /\.tsx?$/.test(f) && !/\.test\./.test(f))
      .map((f) => f.replace(SRC, ""))
      .filter((f) => !EXEMPT.includes(f))
      .filter((f) => readFileSync(join(SRC, f), "utf8").split("\n").some((l) => COLOUR.test(l)));
    expect(offenders).toEqual([]);
  });
});
