/** Shown instantly while a page is being prepared on the server (receipts and checkout pages are rendered per request). */
export default function Loading() {
  return (
    <main className="shell" id="main" aria-busy="true" aria-label="Loading">
      <div className="stack">
        <div className="skeleton sk-line" style={{ width: 120 }}>.</div>
        <div className="skeleton sk-title">.</div>
        <div className="card stack">
          <div className="skeleton sk-line" style={{ width: "70%" }}>.</div>
          <div className="skeleton sk-block" />
        </div>
      </div>
    </main>
  );
}
