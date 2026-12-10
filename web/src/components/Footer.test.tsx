// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { NAV_LINKS } from "@/lib/nav";
import { DEMO_DISCLAIMER, EVIDENCE_URL, PROJECT_REPO, STARTER_KIT_URL } from "@/lib/site";

vi.mock("@/lib/env", () => ({ defaultNetwork: { reversa: "0x33648b39DB3Ed349d05337aeFFD40866DDD0f80D", hasExplorer: true } }));
import { Footer } from "./Footer";

const html = renderToStaticMarkup(<Footer />);
const hrefs = Array.from(html.matchAll(/href="([^"]*)"/g)).map((m) => m[1]);

describe("footer", () => {
  it("holds the disclaimer, the repo, the evidence, the starter-kit credit and the contract with an explorer link", () => {
    expect(html).toContain(DEMO_DISCLAIMER);
    expect(DEMO_DISCLAIMER).toBe("Reversa is a demo store on QDay Aevum testnet. Test tokens only, nothing here has real value.");
    expect(hrefs).toContain(PROJECT_REPO);
    expect(hrefs).toContain(EVIDENCE_URL);
    expect(EVIDENCE_URL).toBe(`${PROJECT_REPO}/blob/main/docs/EVIDENCE.md`);
    expect(hrefs).toContain(STARTER_KIT_URL);
    expect(html).toMatch(/Aevum Starter Kit/);
    expect(html).toMatch(/MIT, PQA Labs/);
    expect(hrefs.some((h) => h.includes("/address/0x33648b39DB3Ed349d05337aeFFD40866DDD0f80D"))).toBe(true);
  });

  it("no longer contains any of the links that are now in the top bar", () => {
    for (const link of NAV_LINKS) {
      expect(hrefs, `href ${link.href}`).not.toContain(link.href);
      expect(html, `label ${link.label}`).not.toContain(`>${link.label}<`);
    }
    expect(html).not.toMatch(/Attack Lab|Merchant|Developer tools/);
  });

  it("every link leaves the site (opens in a new tab), so none is a page link", () => {
    expect(hrefs.length).toBeGreaterThan(0);
    for (const h of hrefs) expect(h, h).toMatch(/^https:\/\//);
  });
});
