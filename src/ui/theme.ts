/**
 * Light or dark: the system's choice until the header toggle sets one, which is kept in `localStorage` (only the
 * word "light" or "dark" - it never leaves the browser). The mode in effect is `data-theme` on `<html>`; the CSS
 * switches its colours on it.
 */

export type Theme = 'light' | 'dark';

const KEY = 'deltastic-theme';
const QUERY = '(prefers-color-scheme: dark)';
const CHANGE = 'deltastic-theme-change';

/** The stored choice, or null (follow the system). Storage can be unavailable (privacy modes): then null. */
function storedTheme(): Theme | null {
  try {
    const value = window.localStorage.getItem(KEY);
    return value === 'light' || value === 'dark' ? value : null;
  } catch {
    return null;
  }
}

function systemTheme(): Theme {
  return window.matchMedia(QUERY).matches ? 'dark' : 'light';
}

/** The mode in effect. */
export function currentTheme(): Theme {
  return storedTheme() ?? systemTheme();
}

function apply(): void {
  document.documentElement.dataset.theme = currentTheme();
  window.dispatchEvent(new Event(CHANGE));
}

/** Chooses a mode (and keeps it); the page switches at once. */
export function setTheme(theme: Theme): void {
  try {
    window.localStorage.setItem(KEY, theme);
  } catch {
    // not kept, but still applied for this visit
  }
  document.documentElement.dataset.theme = theme;
  window.dispatchEvent(new Event(CHANGE));
}

/** Calls `onChange` when the mode in effect changes (the toggle, or the system while nothing is chosen). */
export function subscribeTheme(onChange: () => void): () => void {
  const media = window.matchMedia(QUERY);
  window.addEventListener(CHANGE, onChange);
  media.addEventListener('change', onChange);
  return () => {
    window.removeEventListener(CHANGE, onChange);
    media.removeEventListener('change', onChange);
  };
}

/** Sets `data-theme` before the first render, and keeps following the system while nothing is chosen. */
export function initTheme(): void {
  apply();
  window.matchMedia(QUERY).addEventListener('change', () => {
    if (!storedTheme()) {
      apply();
    }
  });
}
