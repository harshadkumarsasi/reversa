import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";

export const metadata: Metadata = { title: "Developer tools", robots: { index: false, follow: false } };

/** The starter kit's Setup and Docs pages live here, away from the storefront. */
export default function DevLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <div className="dev-bar">
        <div className="shell">
          <strong>Developer tools</strong>
          <Link href="/dev">Setup check</Link>
          <Link href="/dev/docs">Starter kit docs</Link>
          <span>Not part of the storefront. The docs describe the original starter-kit Checkout example.</span>
        </div>
      </div>
      <div id="main">{children}</div>
    </>
  );
}
