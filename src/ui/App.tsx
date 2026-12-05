import { useState } from 'react';
import { MoonIcon, SunIcon } from './brand/icons.tsx';
import { Wordmark } from './brand/Wordmark.tsx';
import { ComparePage } from './ComparePage.tsx';
import { LicensesPage } from './LicensesPage.tsx';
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

  return (
    <div className="app">
      <header className={`app-header${compact && route !== 'licenses' ? ' compact' : ''}`}>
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
        <button
          type="button"
          className="theme-toggle"
          title={`Switch to ${other} mode`}
          aria-label={`Switch to ${other} mode`}
          onClick={() => setTheme(other)}
        >
          {theme === 'dark' ? <SunIcon /> : <MoonIcon />}
        </button>
      </header>

      <main>{route === 'licenses' ? <LicensesPage /> : <ComparePage key={session} onResultShown={setCompact} />}</main>

      <footer className="app-footer">
        {/* a new tab: a comparison on this page stays where it is */}
        <a className="quiet" href="https://github.com/fabelhaft-io/deltastic" target="_blank" rel="noopener noreferrer">
          github.com/fabelhaft-io/deltastic
          <span className="visually-hidden"> (opens in a new tab)</span>
        </a>
        <a className="quiet" href="#/licenses">
          Licenses
        </a>
      </footer>
    </div>
  );
}
