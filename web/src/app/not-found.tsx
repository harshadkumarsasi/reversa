import Link from "next/link";

export default function NotFound() {
  return (
    <main className="shell narrow" id="main">
      <div className="card empty">
        <h2>We could not find that page</h2>
        <p>The link may be old, or the item is no longer in the shop.</p>
        <Link className="btn" href="/">
          Back to the shop
        </Link>
      </div>
    </main>
  );
}
