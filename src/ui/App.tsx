import { useEffect, useState } from 'react';
import { MoonIcon, SunIcon } from './brand/icons.tsx';
import { Wordmark } from './brand/Wordmark.tsx';
import { ComparePage } from './ComparePage.tsx';
import { ImprintPage } from './ImprintPage.tsx';
import { LicensesPage } from './LicensesPage.tsx';
import { OFFICIAL } from './official.ts';
import { OPERATOR_SUPPORT } from './Operator.tsx';
import { PrivacyPage } from './PrivacyPage.tsx';
import { setTheme } from './theme.ts';
import { useColorScheme } from './useColorScheme.ts';
import { useRoute } from './useRoute.ts';

export function App() {
  const route = useRoute();
  // a result is shown: the header gets compact, the result gets the room
  const [compact, setCompact] = useState(false);
  // the headline starts over: a new compare page (empty sides, no result, default options, worker stopped)
  const [session, setSession] = useState(0);
  const theme = useColorScheme();
  const other = theme === 'dark' ? 'light' : 'dark';
  useEffect(guardFileDrops, []);

  return (
    <div className="app">
      <header className={`app-header${compact && route === 'compare' ? ' compact' : ''}`}>
        <h1>
          <a
            href="#/"
            title="Start over"
            onClick={(event) => {
              // a new tab (Ctrl / Cmd / Shift + click) leaves this page as it is
              if (!event.ctrlKey && !event.metaKey && !event.shiftKey) {
                setSession((current) => current + 1);
              }
            }}
          >
            <Wordmark />
          </a>
        </h1>
        <p className="tagline">Compare text and files - line by line, word by word, and by structure.</p>
        <p className="privacy">Your files never leave this browser.</p>
        <div className="header-actions">
          {/* the support link: only in the official build (`official.ts`) */}
          {OFFICIAL && (
            <a
              className="support"
              href={OPERATOR_SUPPORT}
              target="_blank"
              rel="noopener noreferrer"
              title="Buy me a coffee on Ko-fi"
            >
              <span aria-hidden="true">☕</span> <span className="support-label">Support</span>
              <span className="visually-hidden"> deltastic on Ko-fi (opens in a new tab)</span>
            </a>
          )}
          <button
            type="button"
            className="theme-toggle"
            title={`Switch to ${other} mode`}
            aria-label={`Switch to ${other} mode`}
            onClick={() => setTheme(other)}
          >
            {theme === 'dark' ? <SunIcon /> : <MoonIcon />}
          </button>
        </div>
      </header>

      <main>
        {route === 'licenses' ? (
          <LicensesPage />
        ) : OFFICIAL && route === 'imprint' ? (
          <ImprintPage />
        ) : OFFICIAL && route === 'privacy' ? (
          <PrivacyPage />
        ) : (
          <ComparePage key={session} onResultShown={setCompact} />
        )}
      </main>

      <footer className="app-footer">
        <div className="footer-links">
          {/* a new tab: a comparison on this page stays where it is */}
          <a
            className="quiet"
            href="https://github.com/fabelhaft-io/deltastic"
            target="_blank"
            rel="noopener noreferrer"
          >
            github.com/fabelhaft-io/deltastic
            <span className="visually-hidden"> (opens in a new tab)</span>
          </a>
          <a className="quiet" href="#/licenses">
            Licenses
          </a>
          {/* the operator's own pages and support link: only in the official build (`official.ts`) */}
          {OFFICIAL && (
            <>
              <a className="quiet" href="#/imprint">
                Imprint
              </a>
              <a className="quiet" href="#/privacy">
                Privacy
              </a>
              <a className="quiet" href={OPERATOR_SUPPORT} target="_blank" rel="noopener noreferrer">
                Buy me a coffee <span aria-hidden="true">☕</span>
                <span className="visually-hidden"> (opens in a new tab)</span>
              </a>
            </>
          )}
        </div>
        {/* the other tools: a red button below the links, as wide as the page on small screens */}
        <a
          className="more-from"
          href="https://fabelhaft-io.github.io/overview/"
          target="_blank"
          rel="noopener noreferrer"
        >
          More from fabelhaft
          <span className="visually-hidden"> (opens in a new tab)</span>
        </a>
      </footer>
    </div>
  );
}

/**
 * A file dropped beside the drop zones (the file slots) would make the browser open it - leaving the app and the
 * comparison. Outside them, file drags show "no drop" and drops are ignored. The slots handle their drags first
 * (React listens at the root, below the window) and cancel the event themselves, which this leaves alone.
 */
function guardFileDrops() {
  const hasFiles = (event: DragEvent) => event.dataTransfer?.types.includes('Files') ?? false;
  const dragOver = (event: DragEvent) => {
    if (hasFiles(event) && !event.defaultPrevented) {
      event.preventDefault();
      if (event.dataTransfer) {
        event.dataTransfer.dropEffect = 'none';
      }
    }
  };
  const drop = (event: DragEvent) => {
    if (hasFiles(event)) {
      event.preventDefault();
    }
  };
  window.addEventListener('dragover', dragOver);
  window.addEventListener('drop', drop);
  return () => {
    window.removeEventListener('dragover', dragOver);
    window.removeEventListener('drop', drop);
  };
}
