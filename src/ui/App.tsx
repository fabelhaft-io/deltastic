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
  const theme = useColorScheme();
  const other = theme === 'dark' ? 'light' : 'dark';

  return (
    <div className="app">
      <header className={`app-header${compact && route !== 'licenses' ? ' compact' : ''}`}>
        <h1>
          <a href="#/">
            <Wordmark />
          </a>
        </h1>
        <p className="tagline">Compare text and files - line by line, word by word, and by structure.</p>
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

      <main>{route === 'licenses' ? <LicensesPage /> : <ComparePage onResultShown={setCompact} />}</main>

      <footer className="app-footer">
        <span>Your files never leave this browser.</span>
        <a href="#/licenses">Licenses</a>
        <a href="https://github.com/fabelhaft-io/deltastic">Source</a>
      </footer>
    </div>
  );
}
