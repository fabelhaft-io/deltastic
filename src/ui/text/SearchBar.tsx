import { useEffect, useRef, useState, type RefObject } from 'react';
import type { WorkerClient } from '../../worker/client.ts';
import type { DeltasticRequests, SearchInfo } from '../../worker/protocol.ts';
import { formatNumber } from '../format.ts';

/** A search the worker has run: the hits belong to exactly this query. */
export interface AppliedSearch extends SearchInfo {
  query: string;
  caseSensitive: boolean;
}

interface SearchBarProps {
  client: WorkerClient<DeltasticRequests>;
  inputRef: RefObject<HTMLInputElement | null>;
  applied: AppliedSearch | null;
  /** number of the current hit (1-based) */
  current: number | null;
  onApplied: (search: AppliedSearch | null) => void;
  onStep: (direction: 'next' | 'previous') => void;
  onError: (reason: unknown) => void;
  /** Escape: back to the diff */
  onLeave: () => void;
}

/** Typing pauses this long before the worker searches. */
const DEBOUNCE_MS = 200;

/** Search in both files (in the worker): Enter / Shift+Enter or F3 / Shift+F3 step through the hits. */
export function SearchBar({ client, inputRef, applied, current, onApplied, onStep, onError, onLeave }: SearchBarProps) {
  const [query, setQuery] = useState('');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [searching, setSearching] = useState(false);

  useEffect(() => {
    if (query === '') {
      onApplied(null);
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      setSearching(true);
      client
        .request('search', { query, caseSensitive }, { key: 'search', signal: controller.signal })
        .then((info) => onApplied({ ...info, query, caseSensitive }))
        .catch(onError)
        .finally(() => !controller.signal.aborted && setSearching(false));
    }, DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [client, query, caseSensitive, onApplied, onError]);

  const upToDate = applied !== null && applied.query === query && applied.caseSensitive === caseSensitive;
  const status =
    query === ''
      ? ''
      : searching || !upToDate
        ? 'Searching…'
        : applied.total === 0
          ? 'No matches'
          : current
            ? `${formatNumber(current)} of ${formatNumber(applied.total)}`
            : `${formatNumber(applied.total)} ${applied.total === 1 ? 'match' : 'matches'}`;
  const canStep = upToDate && applied.total > 0;

  // Enter while the typed query is not searched yet (the debounce): step once its hits are there, not through the
  // hits of the previous query
  const pendingStep = useRef<'next' | 'previous' | null>(null);
  useEffect(() => {
    const direction = pendingStep.current;
    if (upToDate && direction !== null) {
      pendingStep.current = null;
      onStep(direction);
    }
  });

  return (
    <div className="search" role="search">
      <input
        ref={inputRef}
        type="search"
        placeholder="Search A and B (/)"
        aria-label="Search in both files"
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
          if (event.target.value === '') {
            pendingStep.current = null;
          }
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            const direction = event.shiftKey ? 'previous' : 'next';
            if (upToDate) {
              onStep(direction);
            } else if (query !== '') {
              pendingStep.current = direction;
            }
          } else if (event.key === 'Escape') {
            event.preventDefault();
            onLeave();
          }
        }}
      />
      <label title="Match case">
        <input type="checkbox" checked={caseSensitive} onChange={(event) => setCaseSensitive(event.target.checked)} />{' '}
        Aa
      </label>
      <button
        type="button"
        className="secondary"
        disabled={!canStep}
        aria-label="Previous match"
        title="Previous match (Shift+Enter)"
        onClick={() => onStep('previous')}
      >
        ↑
      </button>
      <button
        type="button"
        className="secondary"
        disabled={!canStep}
        aria-label="Next match"
        title="Next match (Enter)"
        onClick={() => onStep('next')}
      >
        ↓
      </button>
      <span className="search-status" data-testid="search-status" aria-live="polite">
        {status}
      </span>
    </div>
  );
}
