"use client";

/**
 * The last safety net: if the root layout itself crashes, this replaces the whole page.
 * It cannot use the site's stylesheet or components (they may be what broke), so it carries its own small stylesheet,
 * with the light and dark palettes, following the visitor's system setting.
 */
const CSS = `
:root { color-scheme: light dark; --bg:#f5f6f8; --card:#fff; --line:#e1e5ec; --line-strong:#c9cfda; --text:#0e1626; --muted:#55607a; --brand:#0b6b5c; --on-brand:#fff; }
@media (prefers-color-scheme: dark) { :root { --bg:#0a0e14; --card:#121821; --line:#263041; --line-strong:#364358; --text:#e9eef6; --muted:#9eaabd; --brand:#23a18a; --on-brand:#04211b; } }
body { margin:0; min-height:100dvh; display:grid; place-items:center; background:var(--bg); color:var(--text); font-family:system-ui,sans-serif; padding:16px; }
main { max-width:440px; background:var(--card); border:1px solid var(--line); border-radius:16px; padding:32px; text-align:center; }
h1 { font-size:24px; margin:0 0 8px; }
p { color:var(--muted); margin:0 0 20px; }
.row { display:flex; gap:12px; justify-content:center; flex-wrap:wrap; }
.btn { font:inherit; font-weight:600; padding:12px 18px; min-height:44px; border-radius:10px; border:1px solid transparent; cursor:pointer; text-decoration:none; display:inline-flex; align-items:center; }
.primary { background:var(--brand); color:var(--on-brand); }
.secondary { background:transparent; border-color:var(--line-strong); color:var(--text); }
.btn:focus-visible { outline:3px solid #6cb0ff; outline-offset:2px; }
`;

export default function GlobalError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <html lang="en">
      <head>
        <style dangerouslySetInnerHTML={{ __html: CSS }} />
      </head>
      <body>
        <main role="alert">
          <h1>Something went wrong</h1>
          <p>The page could not be shown. Your payments are not affected, and everything is safe on the blockchain.</p>
          <div className="row">
            <button type="button" className="btn primary" onClick={reset}>
              Try again
            </button>
            <a href="/" className="btn secondary">
              Back to the shop
            </a>
          </div>
        </main>
      </body>
    </html>
  );
}
