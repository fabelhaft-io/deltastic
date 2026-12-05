import { useSyncExternalStore } from 'react';
import { currentTheme, subscribeTheme, type Theme } from './theme.ts';

/**
 * The colour scheme the page is shown in (the header toggle, else the system). Canvas drawings read their colours
 * from CSS variables when they draw, so they list this as a dependency to redraw when it switches.
 */
export function useColorScheme(): Theme {
  return useSyncExternalStore(subscribeTheme, currentTheme, () => 'light');
}
