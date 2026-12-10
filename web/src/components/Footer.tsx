import Link from "next/link";

export function Footer() {
  return (
    <footer className="footer">
      <div className="shell">
        <span>Reversa is a demo store on QDay Aevum testnet. Test tokens only, nothing here has real value.</span>
        <nav className="footer-links" aria-label="Footer">
          <Link href="/attack-lab">Attack Lab</Link>
          <Link href="/merchant">Merchant</Link>
          <Link href="/dev">Developer tools</Link>
        </nav>
      </div>
    </footer>
  );
}
