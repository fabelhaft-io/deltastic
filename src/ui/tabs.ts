import type { KeyboardEvent } from 'react';

/**
 * The tab a key moves to in a tab list (the ARIA tabs pattern: one tab stop, arrow keys / Home / End switch), or
 * null for any other key. `from`: the focused tab, else the selected one.
 */
export function tabKeyTarget(event: KeyboardEvent, from: number, count: number): number | null {
  const last = count - 1;
  switch (event.key) {
    case 'ArrowRight':
      return (from + 1) % count;
    case 'ArrowLeft':
      return (from + last) % count;
    case 'Home':
      return 0;
    case 'End':
      return last;
    default:
      return null;
  }
}
