/** The site's navigation. One list, used by the top bar (desktop and the phone menu). The footer does not repeat these. */
export interface NavLink {
  href: string;
  label: string;
}

export const NAV_LINKS: readonly NavLink[] = [
  { href: "/", label: "Shop" },
  { href: "/attack-lab", label: "Attack Lab" },
  { href: "/merchant", label: "Merchant" },
  { href: "/dev", label: "Developer tools" },
];

/** Is this link the current page? The shop is also "current" on a checkout or a receipt, which are part of buying. */
export function isActive(pathname: string, href: string): boolean {
  if (href === "/") return pathname === "/" || pathname.startsWith("/checkout") || pathname.startsWith("/receipt");
  return pathname === href || pathname.startsWith(`${href}/`);
}
