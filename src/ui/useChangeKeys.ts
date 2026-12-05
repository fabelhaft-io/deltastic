import { useEffect, useRef } from 'react';

/**
 * `n` / `p` jump to the next / previous change anywhere on the page (like the text view), unless the user is typing
 * in a field or holds a modifier.
 */
export function useChangeKeys(step: (direction: 1 | -1) => void): void {
  // the latest step without re-subscribing on every render
  const latest = useRef(step);
  useEffect(() => {
    latest.current = step;
  });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (event.altKey || event.ctrlKey || event.metaKey || target?.closest('input, textarea, select')) {
        return;
      }
      if (event.key === 'n' || event.key === 'p') {
        latest.current(event.key === 'n' ? 1 : -1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}
