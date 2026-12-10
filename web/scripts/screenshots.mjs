// Takes screenshots of the app in light and dark at phone and desktop widths, for looking at by hand.
// Output goes to web/.screenshots/ (git-ignored, never committed). Uses the Brave already installed on this machine through
// playwright-core, so nothing is downloaded. It only READS pages: it sends no transactions and uses no wallet.
//
//   node scripts/screenshots.mjs                         # base http://localhost:3103, all pages, both themes, 390 and 1280
//   BASE=http://localhost:3103 PAGES=home,attack node scripts/screenshots.mjs
//   WIDTHS=390 THEMES=dark node scripts/screenshots.mjs
import { chromium } from "playwright-core";
import { mkdirSync } from "node:fs";

const BASE = process.env.BASE ?? "http://localhost:3103";
const BRAVE = process.env.BROWSER_PATH ?? "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser";
const WIDTHS = (process.env.WIDTHS ?? "390,1280").split(",").map(Number);
const THEMES = (process.env.THEMES ?? "light,dark").split(",");
const OUT = new URL("../.screenshots/", import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });

// Receipt keys can be overridden to point at orders in a specific state (see PAGES below).
const R = (key, b) => `/receipt/${key}${b ? `?b=${b}` : ""}`;
const ORDERS = {
  settled: process.env.R_SETTLED ?? R("0x6714be62e9569241255c4c144620c97a32ea43025da39e4716653543eed34dbc", 5347956),
  held: process.env.R_HELD,
  ready: process.env.R_READY,
  partial: process.env.R_PARTIAL,
  refunded: process.env.R_REFUNDED,
  escalated: process.env.R_ESCALATED,
};
const PAGES = {
  home: "/",
  checkout: "/checkout/enamel-pin",
  merchant: "/merchant",
  attack: "/attack-lab",
  dev: "/dev",
  devdocs: "/dev/docs",
  notfound: "/this-page-does-not-exist",
  ...Object.fromEntries(Object.entries(ORDERS).filter(([, v]) => v).map(([k, v]) => [`receipt-${k}`, v])),
};
const only = process.env.PAGES?.split(",");

const browser = await chromium.launch({ executablePath: BRAVE, headless: true });
for (const theme of THEMES) {
  for (const width of WIDTHS) {
    const ctx = await browser.newContext({ viewport: { width, height: 900 }, deviceScaleFactor: 1, colorScheme: theme });
    // Choose the theme the same way a visitor does (the saved choice), before any page script runs.
    await ctx.addInitScript((t) => { try { localStorage.setItem("reversa:theme", t); } catch {} }, theme);
    const messages = [];
    for (const [name, path] of Object.entries(PAGES)) {
      if (only && !only.includes(name)) continue;
      const page = await ctx.newPage();
      page.on("console", (m) => {
        if (!["error", "warning"].includes(m.type())) return;
        if (name === "notfound" && /404/.test(m.text())) return; // the browser logs the page's own 404 status; that is the point of this page
        messages.push(`${name}: ${m.type()}: ${m.text().slice(0, 160)}`);
      });
      page.on("pageerror", (e) => messages.push(`${name}: pageerror: ${String(e).slice(0, 160)}`));
      await page.goto(BASE + path, { waitUntil: "domcontentloaded" });
      await page.waitForLoadState("networkidle", { timeout: 20000 }).catch(() => {});
      await page.waitForTimeout(Number(process.env.SETTLE_MS ?? 4000)); // let polling queries fill in
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      if (overflow > 0) messages.push(`${name}: sideways overflow of ${overflow}px`);
      await page.screenshot({ path: `${OUT}${theme}-${width}-${name}.png`, fullPage: true });
      await page.close();
    }
    await ctx.close();
    console.log(`${theme} ${width}px: done${messages.length ? "\n  " + messages.join("\n  ") : " (no console problems, no sideways overflow)"}`);
  }
}
await browser.close();
