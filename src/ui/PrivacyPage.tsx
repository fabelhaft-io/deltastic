import { OperatorAddress, OperatorMail } from './Operator.tsx';

const GITHUB_PRIVACY = 'https://docs.github.com/site-policy/privacy-policies/github-general-privacy-statement';

/**
 * The privacy policy (Datenschutzerklärung, GDPR Art. 13): in German, like the imprint. It describes what this app
 * really does - keep it in step with the code: files are processed only in the browser (principle 1, enforced by
 * the CSP), the only thing stored is the colour scheme (`theme.ts`), and the host's server logs are the only
 * personal data that reach a server. The hosting section is about GitHub Pages; another host needs its own.
 */
export function PrivacyPage() {
  return (
    <section className="legal">
      <h2>
        Privacy policy <span lang="de">(Datenschutzerklärung)</span>
      </h2>
      <div lang="de">
        <h3>Verantwortlicher</h3>
        <OperatorAddress />
        <p>
          E-Mail: <OperatorMail />
        </p>

        <h3>Das Wichtigste in Kürze</h3>
        <p>
          Die Dateien und Texte, die Sie vergleichen, werden ausschließlich in Ihrem Browser verarbeitet. Sie werden
          nicht hochgeladen, nicht an uns oder Dritte übertragen und nicht gespeichert. Die Seite verbietet sich selbst
          per Content Security Policy jede Datenübertragung (<code>connect-src &apos;none&apos;</code>) und lädt nur
          ihre eigenen Dateien - keine Schriftarten, Skripte oder Inhalte anderer Anbieter. Es gibt keine Cookies, kein
          Tracking und keine Reichweitenmessung.
        </p>

        <h3>Hosting und Server-Logfiles</h3>
        <p>
          Diese Website wird über GitHub Pages bereitgestellt, einen Dienst der GitHub, Inc., 88 Colin P. Kelly Jr.
          Street, San Francisco, CA 94107, USA. Beim Aufruf der Seite verarbeitet GitHub technisch notwendige Daten, die
          Ihr Browser übermittelt, insbesondere Ihre IP-Adresse, Datum und Uhrzeit des Abrufs, die abgerufene Datei
          sowie Browser und Betriebssystem. Das ist nötig, um die Seite auszuliefern und den Betrieb sicher und stabil
          zu halten. Rechtsgrundlage ist Art. 6 Abs. 1 lit. f DSGVO; unser berechtigtes Interesse ist die zuverlässige
          Bereitstellung der Website.
        </p>
        <p>
          Dabei können Daten in die USA übermittelt werden. GitHub ist nach dem EU-US Data Privacy Framework
          zertifiziert, für das ein Angemessenheitsbeschluss der EU-Kommission besteht (Art. 45 DSGVO). Wie lange GitHub
          die Daten speichert, regelt GitHub in seiner{' '}
          <a href={GITHUB_PRIVACY} target="_blank" rel="noopener noreferrer">
            Datenschutzerklärung
            <span className="visually-hidden"> (öffnet in einem neuen Tab)</span>
          </a>
          .
        </p>

        <h3>Speicherung in Ihrem Browser</h3>
        <p>
          Wenn Sie über den Schalter oben rechts zwischen hellem und dunklem Design wählen, speichert die Seite diese
          Wahl (nur das Wort „light“ oder „dark“) im lokalen Speicher Ihres Browsers (<code>localStorage</code>), damit
          sie beim nächsten Besuch erhalten bleibt. Diese Angabe verlässt Ihren Browser nicht. Rechtsgrundlage ist § 25
          Abs. 2 Nr. 2 TDDDG, da die Speicherung für die von Ihnen gewünschte Funktion erforderlich ist. Sie können sie
          jederzeit löschen, indem Sie die Websitedaten in Ihrem Browser entfernen.
        </p>

        <h3>Kontakt per E-Mail</h3>
        <p>
          Wenn Sie uns eine E-Mail schreiben, verarbeiten wir Ihre E-Mail-Adresse und den Inhalt Ihrer Nachricht, um Ihr
          Anliegen zu beantworten. Rechtsgrundlage ist Art. 6 Abs. 1 lit. f DSGVO; unser berechtigtes Interesse ist die
          Beantwortung Ihrer Anfrage. Wir löschen die Daten, sobald sie dafür nicht mehr erforderlich sind und keine
          gesetzlichen Aufbewahrungspflichten entgegenstehen.
        </p>

        <h3>Links zu anderen Websites</h3>
        <p>
          Die Seite verlinkt auf das Projekt bei GitHub. Erst wenn Sie einem solchen Link folgen, gelten die
          Datenschutzbestimmungen des jeweiligen Anbieters.
        </p>

        <h3>Ihre Rechte</h3>
        <p>
          Sie haben das Recht auf Auskunft über die Sie betreffenden personenbezogenen Daten (Art. 15 DSGVO), auf
          Berichtigung (Art. 16), Löschung (Art. 17), Einschränkung der Verarbeitung (Art. 18) und Datenübertragbarkeit
          (Art. 20). Soweit eine Verarbeitung auf Art. 6 Abs. 1 lit. f DSGVO beruht, können Sie ihr aus Gründen, die
          sich aus Ihrer besonderen Situation ergeben, widersprechen (Art. 21 DSGVO). Wenden Sie sich dazu an die oben
          genannte E-Mail-Adresse. Außerdem können Sie sich bei einer Datenschutz-Aufsichtsbehörde beschweren (Art. 77
          DSGVO), insbesondere in dem Mitgliedstaat Ihres Aufenthaltsorts.
        </p>

        <p>Stand: Dezember 2026</p>
      </div>
      <p>
        <a href="#/">Back to the comparison</a>
      </p>
    </section>
  );
}
