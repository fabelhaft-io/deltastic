import { ComparePage } from './ComparePage.tsx';
import { LicensesPage } from './LicensesPage.tsx';
import { useRoute } from './useRoute.ts';

export function App() {
  const route = useRoute();

  return (
    <div className="app">
      <header className="app-header">
        <h1>
          <a href="#/">deltastic</a>
        </h1>
        <p className="tagline">Compare files by structure, not just by lines.</p>
      </header>

      <main>{route === 'licenses' ? <LicensesPage /> : <ComparePage />}</main>

      <footer className="app-footer">
        <span>Your files never leave this browser.</span>
        <a href="#/licenses">Licenses</a>
        <a href="https://github.com/fabelhaft-io/deltastic">Source</a>
      </footer>
    </div>
  );
}
