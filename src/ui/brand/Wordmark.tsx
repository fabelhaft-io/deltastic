/**
 * "deltastic" with "delta" in the brand colour (`--brand`, magenta: apart from the change colours, so it never
 * reads as a change). `docs/logo.svg` draws the same with fixed colours.
 */
export function Wordmark() {
  return (
    <span className="wordmark">
      <span className="delta">delta</span>stic
    </span>
  );
}
