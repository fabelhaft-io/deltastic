/**
 * "deltastic" with "delta" in the brand colour (`--brand`, magenta) and "stic" in the blue of side B
 * (`--changed-b`): the site's two colours. `docs/logo.svg` draws the same with fixed colours.
 */
export function Wordmark() {
  return (
    <span className="wordmark">
      <span className="delta">delta</span>
      <span className="stic">stic</span>
    </span>
  );
}
