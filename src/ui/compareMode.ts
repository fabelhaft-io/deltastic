/**
 * "Compare by structure / as text", kept in `localStorage` once chosen (only the word "structure" or "text" - it
 * never leaves the browser), so the next visit and "start over" compare the same way. Like the colour scheme
 * (`theme.ts`); the privacy policy names both.
 */

const KEY = 'deltastic-compare';

/** The stored choice: true for "by structure", false for "as text", null if none (or storage is unavailable). */
export function storedByStructure(): boolean | null {
  try {
    const value = window.localStorage.getItem(KEY);
    return value === 'structure' ? true : value === 'text' ? false : null;
  } catch {
    return null;
  }
}

/** Keeps the choice; without storage (privacy modes) it only holds for this visit. */
export function storeByStructure(byStructure: boolean): void {
  try {
    window.localStorage.setItem(KEY, byStructure ? 'structure' : 'text');
  } catch {
    // not kept
  }
}
