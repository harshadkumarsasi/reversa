// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isActive, NAV_LINKS } from "@/lib/nav";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let pathname = "/";
vi.mock("next/navigation", () => ({ usePathname: () => pathname }));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode } & Record<string, unknown>) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

import { SiteHeader } from "./SiteHeader";

let container: HTMLDivElement;
let root: Root;
const render = async () => act(async () => { root.render(<SiteHeader endSlot={<button type="button" data-testid="wallet">Connect Wallet</button>} />); });
const $ = (sel: string) => container.querySelector<HTMLElement>(sel)!;
const $$ = (sel: string) => Array.from(container.querySelectorAll<HTMLElement>(sel));
const key = async (k: string, shift = false) => act(async () => { document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: k, shiftKey: shift, bubbles: true, cancelable: true })); });
const menuButton = () => $("button.menu-btn") as HTMLButtonElement;
const panel = () => $("#mobile-nav");

beforeEach(() => {
  pathname = "/";
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
});

describe("which link is current", () => {
  it("the shop is current on /, a checkout and a receipt", () => {
    for (const p of ["/", "/checkout/enamel-pin", "/receipt/0xabc"]) expect(isActive(p, "/"), p).toBe(true);
  });
  it("other links match their own section only", () => {
    expect(isActive("/attack-lab", "/attack-lab")).toBe(true);
    expect(isActive("/merchant", "/merchant")).toBe(true);
    expect(isActive("/dev", "/dev")).toBe(true);
    expect(isActive("/dev/docs", "/dev")).toBe(true);
    expect(isActive("/merchant", "/attack-lab")).toBe(false);
    expect(isActive("/devices", "/dev")).toBe(false); // not a prefix match on letters
    expect(isActive("/attack-lab", "/")).toBe(false);
  });
});

describe("the top bar", () => {
  it("shows Shop, Attack Lab, Merchant and Developer tools, Merchant included for everyone", async () => {
    await render();
    const labels = $$("nav.nav-desktop a").map((a) => a.textContent);
    expect(labels).toEqual(["Shop", "Attack Lab", "Merchant", "Developer tools"]);
    expect(NAV_LINKS.map((l) => l.href)).toEqual(["/", "/attack-lab", "/merchant", "/dev"]);
  });

  it("marks only the current page with aria-current", async () => {
    pathname = "/attack-lab";
    await render();
    const current = $$("nav.nav-desktop a[aria-current='page']");
    expect(current.map((a) => a.textContent)).toEqual(["Attack Lab"]);
  });

  it("marks the shop on a receipt, and Developer tools on /dev/docs", async () => {
    pathname = "/receipt/0xabc";
    await render();
    expect($$("nav.nav-desktop a[aria-current='page']").map((a) => a.textContent)).toEqual(["Shop"]);
    pathname = "/dev/docs";
    await render();
    expect($$("nav.nav-desktop a[aria-current='page']").map((a) => a.textContent)).toEqual(["Developer tools"]);
  });

  it("keeps the wallet slot outside the menu, so it is always visible", async () => {
    await render();
    const wallet = $("[data-testid='wallet']");
    expect(wallet).toBeTruthy();
    expect(panel().contains(wallet)).toBe(false);
    expect($(".topbar-end").contains(wallet)).toBe(true);
    await act(async () => { menuButton().click(); });
    expect(panel().contains(wallet)).toBe(false);
  });
});

describe("the phone menu", () => {
  it("starts closed: aria-expanded=false and the panel is hidden", async () => {
    await render();
    expect(menuButton().getAttribute("aria-expanded")).toBe("false");
    expect(menuButton().getAttribute("aria-controls")).toBe("mobile-nav");
    expect(panel().hasAttribute("hidden")).toBe(true);
  });

  it("opens and closes with the button, and its name says what it will do", async () => {
    await render();
    expect(menuButton().getAttribute("aria-label")).toBe("Open menu");
    await act(async () => { menuButton().click(); });
    expect(menuButton().getAttribute("aria-expanded")).toBe("true");
    expect(menuButton().getAttribute("aria-label")).toBe("Close menu");
    expect(panel().hasAttribute("hidden")).toBe(false);
    expect($$("#mobile-nav a").map((a) => a.textContent)).toEqual(["Shop", "Attack Lab", "Merchant", "Developer tools"]);
    await act(async () => { menuButton().click(); });
    expect(menuButton().getAttribute("aria-expanded")).toBe("false");
    expect(panel().hasAttribute("hidden")).toBe(true);
  });

  it("moves focus to the first link when it opens", async () => {
    await render();
    await act(async () => { menuButton().click(); });
    expect(document.activeElement).toBe($$("#mobile-nav a")[0]);
  });

  it("Escape closes it and puts focus back on the button", async () => {
    await render();
    await act(async () => { menuButton().click(); });
    await key("Escape");
    expect(menuButton().getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(menuButton());
  });

  it("closes when the page changes", async () => {
    await render();
    await act(async () => { menuButton().click(); });
    expect(menuButton().getAttribute("aria-expanded")).toBe("true");
    pathname = "/merchant";
    await render();
    expect(menuButton().getAttribute("aria-expanded")).toBe("false");
    expect(panel().hasAttribute("hidden")).toBe(true);
  });

  it("closes on a click outside, but not on a click inside", async () => {
    await render();
    await act(async () => { menuButton().click(); });
    await act(async () => { panel().dispatchEvent(new MouseEvent("pointerdown", { bubbles: true })); });
    expect(menuButton().getAttribute("aria-expanded")).toBe("true");
    await act(async () => { document.body.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true })); });
    expect(menuButton().getAttribute("aria-expanded")).toBe("false");
  });

  it("keeps focus inside while open: Tab wraps from the last link to the menu button, Shift+Tab from the button to the last link", async () => {
    await render();
    await act(async () => { menuButton().click(); });
    const links = $$("#mobile-nav a");
    // Tab through: link1 -> link2 -> link3 -> link4 -> button -> link1
    for (let i = 1; i < links.length; i++) { await key("Tab"); expect(document.activeElement).toBe(links[i]); }
    await key("Tab");
    expect(document.activeElement).toBe(menuButton());
    await key("Tab");
    expect(document.activeElement).toBe(links[0]);
    // Shift+Tab from the first link goes to the button, and again to the last link
    await key("Tab", true);
    expect(document.activeElement).toBe(menuButton());
    await key("Tab", true);
    expect(document.activeElement).toBe(links[links.length - 1]);
  });

  it("does not trap focus or react to Escape while closed", async () => {
    await render();
    (container.querySelector("a.brand") as HTMLElement).focus();
    await key("Tab");
    expect(document.activeElement).toBe(container.querySelector("a.brand")); // nothing moved it: the browser's own Tab handles it
    await key("Escape");
    expect(menuButton().getAttribute("aria-expanded")).toBe("false");
  });
});
