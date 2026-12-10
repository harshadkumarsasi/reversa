/** The Reversa mark: a coin with a return arrow. Also used as the favicon (app/icon.svg). */
export function Mark({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden="true">
      <rect width="32" height="32" rx="9" fill="#0b6b5c" />
      <path d="M21.5 11.5H13a4.5 4.5 0 0 0 0 9h6" stroke="#fff" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M17.5 8l4 3.5-4 3.5" stroke="#fff" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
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
