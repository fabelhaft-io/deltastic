import { useEffect, useState } from 'react';
import { ignorable, messageOf } from '../text/requests.ts';

export type Loaded<T> = { state: 'loading' } | { state: 'done'; data: T } | { state: 'error'; message: string };

/**
 * The result of a worker request, loaded again when `key` changes (null: not yet); an answer for an earlier key is
 * dropped. `load` is read when the key changes, so it may be a new function on every render.
 */
export function useLoad<T>(key: string | null, load: () => Promise<T>): Loaded<T> {
  const [result, setResult] = useState<{ key: string | null; loaded: Loaded<T> }>({
    key,
    loaded: { state: 'loading' },
  });

  useEffect(() => {
    if (key === null) {
      return;
    }
    let current = true;
    load()
      .then((data) => current && setResult({ key, loaded: { state: 'done', data } }))
      .catch((reason: unknown) => {
        if (current && !ignorable(reason)) {
          setResult({ key, loaded: { state: 'error', message: messageOf(reason) } });
        }
      });
    return () => {
      current = false;
    };
    // `load` belongs to the key
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  return key !== null && result.key === key ? result.loaded : { state: 'loading' };
}
