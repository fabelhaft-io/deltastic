import { OperatorAddress, OperatorMail } from './Operator.tsx';

const GITHUB_PRIVACY = 'https://docs.github.com/site-policy/privacy-policies/github-general-privacy-statement';

/**
 * The privacy policy (Datenschutzerklärung, GDPR Art. 13), in English and German - the German version is the one
 * that applies, and both must say the same. It describes what this app really does - keep it in step with the
 * code: files are processed only in the browser (principle 1, enforced by the CSP), the only things stored are the
 * colour scheme (`theme.ts`) and the compare mode (`compareMode.ts`), and the host's server logs are the only personal data that reach a server. The
 * hosting section is about GitHub Pages; another host needs its own.
 */
export function PrivacyPage() {
  return (
    <section className="legal">
      <h2>
        Privacy policy <span lang="de">(Datenschutzerklärung)</span>
      </h2>
      <p className="note">
        In English and German; if they differ, the German version applies.
        <br />
        <span lang="de">Auf Englisch und Deutsch; bei Abweichungen gilt die deutsche Fassung.</span>
      </p>

      <div lang="en">
        <h3>English</h3>

        <h4>Controller</h4>
        <OperatorAddress country="Germany" />
        <p>
          E-mail: <OperatorMail />
        </p>

        <h4>In short</h4>
        <p>
          The files and text you compare are processed only in your browser. They are not uploaded, not sent to us or
          anyone else, and not stored. The page's Content Security Policy forbids it to send any data (
          <code>connect-src &apos;none&apos;</code>), and it loads only its own files - no fonts, scripts or content
          from other providers. There are no cookies, no tracking and no analytics.
        </p>

        <h4>Hosting and server log files</h4>
        <p>
          This website is provided through GitHub Pages, a service of GitHub, Inc., 88 Colin P. Kelly Jr. Street, San
          Francisco, CA 94107, USA. When you open the page, GitHub processes technically necessary data your browser
          sends, in particular your IP address, the date and time of the request, the requested file, and your browser
          and operating system. This is needed to deliver the page and to keep it secure and stable. The legal basis is
          Art. 6(1)(f) GDPR; our legitimate interest is providing the website reliably.
        </p>
        <p>
          Data may be transferred to the USA in the process. GitHub is certified under the EU-U.S. Data Privacy
          Framework, for which an adequacy decision of the European Commission exists (Art. 45 GDPR). How long GitHub
          keeps the data is set out in its{' '}
          <a href={GITHUB_PRIVACY} target="_blank" rel="noopener noreferrer">
            privacy statement
            <span className="visually-hidden"> (opens in a new tab)</span>
          </a>
          .
        </p>

        <h4>Storage in your browser</h4>
        <p>
          The page remembers two settings once you choose them, in your browser&apos;s local storage (
          <code>localStorage</code>), so that they are kept for your next visit: the light or dark design from the
          switch at the top right (only the word &ldquo;light&rdquo; or &ldquo;dark&rdquo;), and whether files are
          compared by structure or as text (only the word &ldquo;structure&rdquo; or &ldquo;text&rdquo;). This
          information never leaves your browser. The legal basis is § 25(2) no. 2 TDDDG, as storing it is necessary for
          the function you asked for. You can delete it at any time by clearing this site&apos;s data in your browser.
        </p>

        <h4>Contact by e-mail</h4>
        <p>
          If you write us an e-mail, we process your e-mail address and the content of your message to answer your
          request. The legal basis is Art. 6(1)(f) GDPR; our legitimate interest is answering your request. We delete
          the data as soon as it is no longer needed for that, unless statutory retention obligations apply.
        </p>

        <h4>Links to other websites</h4>
        <p>
          The page links to the project on GitHub and to our page on Ko-fi, where you can support the project. These are
          plain links: nothing is loaded from these providers until you follow one. Only then does the privacy policy of
          that provider apply - for a payment on Ko-fi, that of Ko-fi and of the payment service you choose there.
        </p>

        <h4>Your rights</h4>
        <p>
          You have the right of access to the personal data concerning you (Art. 15 GDPR), to rectification (Art. 16),
          erasure (Art. 17), restriction of processing (Art. 18) and data portability (Art. 20). Where processing is
          based on Art. 6(1)(f) GDPR, you can object to it on grounds relating to your particular situation (Art. 21
          GDPR). To do so, write to the e-mail address above. You also have the right to lodge a complaint with a data
          protection supervisory authority (Art. 77 GDPR), in particular in the member state of your habitual residence.
        </p>
        <p>
          Please note: we ourselves keep no personal data about the visitors of this website. Your files never leave
          your browser, and we have no access to the server logs GitHub keeps. A request to us will therefore find no
          data about you - unless you have written to us by e-mail, in which case we hold your address and your message.
          For the server logs, please contact GitHub directly (see its privacy statement above).
        </p>

        <p>Last updated: December 2026</p>
      </div>

      <div lang="de">
        <h3>Deutsch</h3>

        <h4>Verantwortlicher</h4>
        <OperatorAddress country="Deutschland" />
        <p>
          E-Mail: <OperatorMail />
        </p>

        <h4>Das Wichtigste in Kürze</h4>
        <p>
          Die Dateien und Texte, die Sie vergleichen, werden ausschließlich in Ihrem Browser verarbeitet. Sie werden
          nicht hochgeladen, nicht an uns oder Dritte übertragen und nicht gespeichert. Die Seite verbietet sich selbst
          per Content Security Policy jede Datenübertragung (<code>connect-src &apos;none&apos;</code>) und lädt nur
          ihre eigenen Dateien - keine Schriftarten, Skripte oder Inhalte anderer Anbieter. Es gibt keine Cookies, kein
          Tracking und keine Reichweitenmessung.
        </p>

        <h4>Hosting und Server-Logfiles</h4>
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

        <h4>Speicherung in Ihrem Browser</h4>
        <p>
          Die Seite merkt sich zwei Einstellungen, sobald Sie sie wählen, im lokalen Speicher Ihres Browsers (
          <code>localStorage</code>), damit sie beim nächsten Besuch erhalten bleiben: das helle oder dunkle Design über
          den Schalter oben rechts (nur das Wort „light“ oder „dark“) und ob Dateien nach Struktur oder als Text
          verglichen werden (nur das Wort „structure“ oder „text“). Diese Angaben verlassen Ihren Browser nicht.
          Rechtsgrundlage ist § 25 Abs. 2 Nr. 2 TDDDG, da die Speicherung für die von Ihnen gewünschte Funktion
          erforderlich ist. Sie können sie jederzeit löschen, indem Sie die Websitedaten in Ihrem Browser entfernen.
        </p>

        <h4>Kontakt per E-Mail</h4>
        <p>
          Wenn Sie uns eine E-Mail schreiben, verarbeiten wir Ihre E-Mail-Adresse und den Inhalt Ihrer Nachricht, um Ihr
          Anliegen zu beantworten. Rechtsgrundlage ist Art. 6 Abs. 1 lit. f DSGVO; unser berechtigtes Interesse ist die
          Beantwortung Ihrer Anfrage. Wir löschen die Daten, sobald sie dafür nicht mehr erforderlich sind und keine
          gesetzlichen Aufbewahrungspflichten entgegenstehen.
        </p>

        <h4>Links zu anderen Websites</h4>
        <p>
          Die Seite verlinkt auf das Projekt bei GitHub und auf unsere Seite bei Ko-fi, über die Sie das Projekt
          unterstützen können. Es sind einfache Links: Von diesen Anbietern wird nichts geladen, solange Sie keinem
          davon folgen. Erst dann gelten die Datenschutzbestimmungen des jeweiligen Anbieters - bei einer Zahlung über
          Ko-fi die von Ko-fi und des dort gewählten Zahlungsdienstes.
        </p>

        <h4>Ihre Rechte</h4>
        <p>
          Sie haben das Recht auf Auskunft über die Sie betreffenden personenbezogenen Daten (Art. 15 DSGVO), auf
          Berichtigung (Art. 16), Löschung (Art. 17), Einschränkung der Verarbeitung (Art. 18) und Datenübertragbarkeit
          (Art. 20). Soweit eine Verarbeitung auf Art. 6 Abs. 1 lit. f DSGVO beruht, können Sie ihr aus Gründen, die
          sich aus Ihrer besonderen Situation ergeben, widersprechen (Art. 21 DSGVO). Wenden Sie sich dazu an die oben
          genannte E-Mail-Adresse. Außerdem können Sie sich bei einer Datenschutz-Aufsichtsbehörde beschweren (Art. 77
          DSGVO), insbesondere in dem Mitgliedstaat Ihres Aufenthaltsorts.
        </p>
        <p>
          Bitte beachten Sie: Wir selbst speichern keine personenbezogenen Daten über die Besucher dieser Website. Ihre
          Dateien verlassen Ihren Browser nicht, und auf die Server-Logfiles von GitHub haben wir keinen Zugriff. Eine
          Anfrage an uns wird daher ergeben, dass uns keine Daten über Sie vorliegen - es sei denn, Sie haben uns per
          E-Mail geschrieben; dann liegen uns Ihre Adresse und Ihre Nachricht vor. Wegen der Server-Logfiles wenden Sie
          sich bitte direkt an GitHub (siehe dessen Datenschutzerklärung oben).
        </p>

        <p>Stand: Dezember 2026</p>
      </div>

      <p>
        <a href="#/">Back to the comparison</a>
      </p>
    </section>
  );
}
