import { OperatorAddress, OperatorMail } from './Operator.tsx';

/**
 * The legal notice required for websites in Germany (Impressum, § 5 DDG): name, an address for service and a way
 * to get in touch quickly. In English and German; the German version is the one that applies.
 */
export function ImprintPage() {
  return (
    <section className="legal">
      <h2>
        Imprint <span lang="de">(Impressum)</span>
      </h2>
      <p className="note">
        In English and German; if they differ, the German version applies.
        <br />
        <span lang="de">Auf Englisch und Deutsch; bei Abweichungen gilt die deutsche Fassung.</span>
      </p>

      <div lang="en">
        <h3>English</h3>
        <h4>Information according to § 5 DDG (German Digital Services Act)</h4>
        <OperatorAddress country="Germany" />
        <h4>Contact</h4>
        <p>
          E-mail: <OperatorMail />
        </p>
      </div>

      <div lang="de">
        <h3>Deutsch</h3>
        <h4>Angaben gemäß § 5 DDG</h4>
        <OperatorAddress country="Deutschland" />
        <h4>Kontakt</h4>
        <p>
          E-Mail: <OperatorMail />
        </p>
      </div>

      <p>
        <a href="#/">Back to the comparison</a>
      </p>
    </section>
  );
}
