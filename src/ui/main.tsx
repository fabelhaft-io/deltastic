import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { initTheme } from './theme.ts';
import './styles.css';

const root = document.getElementById('root');
if (!root) {
  throw new Error('missing #root element');
}

// before the first render: the colours are right from the first frame
initTheme();

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
