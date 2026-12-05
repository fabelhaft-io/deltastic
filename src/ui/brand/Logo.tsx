/**
 * The mark: a delta, its outline running from A's orange to B's blue (the change colours, so it follows light and
 * dark mode). `public/favicon.svg` and `docs/logo.svg` draw the same shape with fixed colours.
 */
export function Logo() {
  return (
    <svg className="logo" viewBox="0 0 32 32" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id="logo-gradient" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" style={{ stopColor: 'var(--changed-a)' }} />
          <stop offset="1" style={{ stopColor: 'var(--changed-b)' }} />
        </linearGradient>
      </defs>
      <path d="M16 4.5 28.5 27h-25Z" fill="none" stroke="url(#logo-gradient)" strokeWidth="4" strokeLinejoin="round" />
    </svg>
  );
}

/** "deltastic" with "delta" in the change colours. */
export function Wordmark() {
  return (
    <span className="wordmark">
      <span className="delta">delta</span>stic
    </span>
  );
}
