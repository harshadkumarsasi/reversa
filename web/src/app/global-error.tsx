"use client";

/**
 * The last safety net: if the root layout itself crashes, this replaces the whole page.
 * It cannot use the site's stylesheet or components (they may be what broke), so it carries its own small styles.
 */
export default function GlobalError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <html lang="en">
      <body style={{ margin: 0, minHeight: "100dvh", display: "grid", placeItems: "center", background: "#f5f6f8", color: "#0e1626", fontFamily: "system-ui, sans-serif", padding: 16 }}>
        <main style={{ maxWidth: 440, background: "#fff", border: "1px solid #e1e5ec", borderRadius: 16, padding: 32, textAlign: "center" }} role="alert">
          <h1 style={{ fontSize: 24, margin: "0 0 8px" }}>Something went wrong</h1>
          <p style={{ color: "#55607a", margin: "0 0 20px" }}>The page could not be shown. Your payments are not affected, and everything is safe on the blockchain.</p>
          <div style={{ display: "flex", gap: 12, justifyContent: "center", flexWrap: "wrap" }}>
            <button type="button" onClick={reset} style={{ font: "inherit", fontWeight: 600, padding: "12px 18px", minHeight: 44, borderRadius: 10, border: 0, background: "#0b6b5c", color: "#fff", cursor: "pointer" }}>
              Try again
            </button>
            <a href="/" style={{ font: "inherit", fontWeight: 600, padding: "12px 18px", minHeight: 44, borderRadius: 10, border: "1px solid #c9cfda", color: "#0e1626", textDecoration: "none", display: "inline-flex", alignItems: "center" }}>
              Back to the shop
            </a>
          </div>
        </main>
      </body>
    </html>
  );
}
