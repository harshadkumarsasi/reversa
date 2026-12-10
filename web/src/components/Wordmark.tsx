/** The Reversa mark: a coin with a return arrow. Colours come from the theme tokens. The favicon (app/icon.svg) is the same drawing. */
export function Mark({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden="true">
      <rect width="32" height="32" rx="9" fill="var(--mark-bg)" />
      <path d="M21.5 11.5H13a4.5 4.5 0 0 0 0 9h6" stroke="var(--mark-fg)" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M17.5 8l4 3.5-4 3.5" stroke="var(--mark-fg)" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function Wordmark() {
  return (
    <>
      <Mark />
      <span className="brand-name">Reversa</span>
    </>
  );
}
