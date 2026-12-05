/**
 * The legal notice required for websites in Germany (Impressum, § 5 DDG): name, an address for service and a way
 * to get in touch quickly. In German, as the law it follows; the heading names both.
 */
export function ImprintPage() {
  return (
    <section className="imprint">
      <h2>
        Imprint <span lang="de">(Impressum)</span>
      </h2>
      <div lang="de">
        <h3>Angaben gemäß § 5 DDG</h3>
        <address>
          Lucas Brandenburg
          <br />
          c/o Autorenglück #12083
          <br />
          Albert-Einstein-Str. 47
          <br />
          02977 Hoyerswerda
          <br />
          Deutschland
        </address>
        <h3>Kontakt</h3>
        <p>
          E-Mail: <a href="mailto:deltastic@fabelhaft.io">deltastic@fabelhaft.io</a>
        </p>
      </div>
      <p>
        <a href="#/">Back to the comparison</a>
      </p>
    </section>
  );
}
