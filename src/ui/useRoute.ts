import { useSyncExternalStore } from 'react';

export type Route = 'compare' | 'licenses' | 'imprint';

function subscribe(onChange: () => void): () => void {
  window.addEventListener('hashchange', onChange);
  return () => window.removeEventListener('hashchange', onChange);
}

/**
 * Hash routing (`#/licenses`, `#/imprint`): works on any static host and under any base path, no server rewrites
 * needed.
 */
export function useRoute(): Route {
  const hash = useSyncExternalStore(subscribe, () => window.location.hash);
  return hash === '#/licenses' ? 'licenses' : hash === '#/imprint' ? 'imprint' : 'compare';
}
