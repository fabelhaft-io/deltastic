import { useState } from 'react';
import { Logo, Wordmark } from './brand/Logo.tsx';
import { ComparePage } from './ComparePage.tsx';
import { LicensesPage } from './LicensesPage.tsx';
import { useRoute } from './useRoute.ts';

export function App() {
  const route = useRoute();
  // a result is shown: the header gets compact, the result gets the room
  const [compact, setCompact] = useState(false);

  return (
    <div className="app">
      <header className={`app-header${compact && route !== 'licenses' ? ' compact' : ''}`}>
        <h1>
          <a href="#/">
            <Logo />
            <Wordmark />
          </a>
        </h1>
        <p className="tagline">Compare text and files - line by line, word by word, and by structure.</p>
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
