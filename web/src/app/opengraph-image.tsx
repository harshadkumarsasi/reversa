import { ImageResponse } from "next/og";

/** The social preview (link cards on X, Slack, Discord...). Drawn in code so there is no image file to keep in step with the brand. */
export const alt = "Reversa: checkout with protected refunds";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default function OpengraphImage() {
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", justifyContent: "space-between", padding: 72, background: "#0b6b5c", color: "#ffffff", fontFamily: "sans-serif" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 20 }}>
          <svg width="84" height="84" viewBox="0 0 32 32" fill="none">
            <rect width="32" height="32" rx="9" fill="#ffffff" />
            <path d="M21.5 11.5H13a4.5 4.5 0 0 0 0 9h6" stroke="#0b6b5c" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
            <path d="M17.5 8l4 3.5-4 3.5" stroke="#0b6b5c" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <div style={{ fontSize: 56, fontWeight: 700, letterSpacing: -1 }}>Reversa</div>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
          <div style={{ fontSize: 76, fontWeight: 700, lineHeight: 1.05, letterSpacing: -2, maxWidth: 980 }}>Refunds that can only come back to you.</div>
          <div style={{ fontSize: 34, color: "#cdebe4", maxWidth: 940 }}>A checkout where a hijacked refund agent cannot send money anywhere but back to the payer.</div>
        </div>
        <div style={{ display: "flex", gap: 16, fontSize: 28, color: "#e3f3ef" }}>
          <div style={{ display: "flex", padding: "10px 22px", border: "2px solid #7fc4b6", borderRadius: 999 }}>QDay Aevum testnet</div>
          <div style={{ display: "flex", padding: "10px 22px", border: "2px solid #7fc4b6", borderRadius: 999 }}>Gasless tUSD8</div>
          <div style={{ display: "flex", padding: "10px 22px", border: "2px solid #7fc4b6", borderRadius: 999 }}>Contract-enforced limits</div>
        </div>
      </div>
    ),
    size,
  );
}
