import { useSyncExternalStore } from 'react';

export type Route = 'compare' | 'licenses' | 'imprint' | 'privacy';

const ROUTES: Record<string, Route> = { '#/licenses': 'licenses', '#/imprint': 'imprint', '#/privacy': 'privacy' };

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
