import { useSyncExternalStore } from 'react';
import { OFFICIAL } from './official.ts';

export type Route = 'compare' | 'licenses' | 'imprint' | 'privacy';

// the imprint and privacy policy only exist in the official build (`official.ts`)
const ROUTES: Record<string, Route> = {
  '#/licenses': 'licenses',
  ...(OFFICIAL ? { '#/imprint': 'imprint', '#/privacy': 'privacy' } : {}),
};

function subscribe(onChange: () => void): () => void {
  window.addEventListener('hashchange', onChange);
  return () => window.removeEventListener('hashchange', onChange);
}

/**
 * Hash routing (`#/licenses`, `#/imprint`, `#/privacy`): works on any static host and under any base path, no server
 * rewrites needed.
 */
export function useRoute(): Route {
  const hash = useSyncExternalStore(subscribe, () => window.location.hash);
  return ROUTES[hash] ?? 'compare';
}
