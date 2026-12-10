"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { isActive, NAV_LINKS } from "@/lib/nav";
import { Wordmark } from "./Wordmark";

/**
 * The top bar: wordmark, the page links, and `endSlot` (theme toggle and wallet button) which stays visible at every width.
 * On a phone the links collapse into a menu: a button with aria-expanded that
 *   - closes when the page changes, when Escape is pressed (focus returns to the button), and when you click outside,
 *   - keeps keyboard focus inside the menu (the button and its links) while it is open.
 * The wallet button is never inside the menu, so it is always reachable.
 */
export function SiteHeader({ endSlot }: { endSlot?: ReactNode }) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);

  // A new page closes the menu.
  useEffect(() => setOpen(false), [pathname]);

  useEffect(() => {
    if (!open) return;
    const links = () => Array.from(panel.current?.querySelectorAll<HTMLAnchorElement>("a") ?? []);
    links()[0]?.focus();

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setOpen(false);
        button.current?.focus();
        return;
      }
      if (e.key !== "Tab") return;
      // Focus cycles through: the menu button, then the links. It cannot leave the menu while it is open.
      const ring: HTMLElement[] = [...(button.current ? [button.current] : []), ...links()];
      const at = ring.indexOf(document.activeElement as HTMLElement);
      const next = e.shiftKey ? (at <= 0 ? ring.length - 1 : at - 1) : at === ring.length - 1 ? 0 : at + 1;
      e.preventDefault();
      ring[next]?.focus();
    };
    const onPointer = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!panel.current?.contains(t) && !button.current?.contains(t)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [open]);

  return (
    <header className="topbar">
      <div className="shell topbar-row">
        <Link href="/" className="brand" aria-label="Reversa home">
          <Wordmark />
        </Link>
        <nav className="nav nav-desktop" aria-label="Main">
          {NAV_LINKS.map((l) => (
            <Link key={l.href} href={l.href} aria-current={isActive(pathname, l.href) ? "page" : undefined}>
              {l.label}
            </Link>
          ))}
        </nav>
        <div className="topbar-end">
          {endSlot}
          <button
            ref={button}
            type="button"
            className="menu-btn"
            aria-label={open ? "Close menu" : "Open menu"}
            aria-expanded={open}
            aria-controls="mobile-nav"
            onClick={() => setOpen((o) => !o)}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              {open ? <path d="M6 6l12 12M18 6L6 18" /> : <path d="M4 7h16M4 12h16M4 17h16" />}
            </svg>
          </button>
        </div>
      </div>
      <nav ref={panel} id="mobile-nav" className="nav-panel" aria-label="Main menu" hidden={!open}>
        <div className="shell">
          {NAV_LINKS.map((l) => (
            <Link key={l.href} href={l.href} aria-current={isActive(pathname, l.href) ? "page" : undefined}>
              {l.label}
            </Link>
          ))}
        </div>
      </nav>
    </header>
  );
}
