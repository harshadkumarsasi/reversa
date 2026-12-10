"use client";

import { useEffect } from "react";

/** Shown if a page crashes while rendering. The message never includes technical details. */
export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error("[app] render error", error.digest ?? "", error.message);
  }, [error]);
  return (
    <main className="shell narrow" id="main">
      <div className="card empty" role="alert">
        <h2>Something went wrong</h2>
        <p>That page could not be shown. Your payments are not affected. Try again, or go back to the shop.</p>
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap", justifyContent: "center" }}>
          <button type="button" className="btn" onClick={reset}>
            Try again
          </button>
          <a className="btn secondary" href="/">
            Back to the shop
          </a>
        </div>
      </div>
    </main>
  );
}
