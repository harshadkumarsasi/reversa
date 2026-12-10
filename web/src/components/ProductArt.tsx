/** Simple line art per sku, so the shop has pictures without shipping image files. */
const stroke = { stroke: "var(--brand-text)", strokeWidth: 2.2, strokeLinecap: "round" as const, strokeLinejoin: "round" as const, fill: "none" };

export function ProductArt({ sku }: { sku: string }) {
  return (
    <svg viewBox="0 0 64 64" role="img" aria-label="" focusable="false" aria-hidden="true">
      {sku === "sticker-pack" && (
        <g {...stroke}>
          <rect x="10" y="14" width="30" height="30" rx="8" />
          <path d="M40 24h6a8 8 0 0 1 8 8v10a8 8 0 0 1-8 8H32a8 8 0 0 1-8-8v-2" />
          <path d="M20 29l5 5 8-9" />
        </g>
      )}
      {sku === "enamel-pin" && (
        <g {...stroke}>
          <path d="M32 8l6.5 13 14.5 2-10.5 10.2 2.5 14.3L32 40.6 19 47.5l2.5-14.3L11 23l14.5-2z" />
          <circle cx="32" cy="29" r="4" />
        </g>
      )}
      {sku === "canvas-tote" && (
        <g {...stroke}>
          <path d="M12 24h40l-3 28a3 3 0 0 1-3 2.7H18a3 3 0 0 1-3-2.7z" />
          <path d="M22 24v-5a10 10 0 0 1 20 0v5" />
        </g>
      )}
    </svg>
  );
}
