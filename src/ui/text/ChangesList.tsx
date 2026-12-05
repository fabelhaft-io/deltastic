import { useCallback, useEffect, useState, type CSSProperties } from 'react';
import type { ChangeEntry, ChangeFilter, ChangeKind, SnippetPart } from '../../core/diff/text/changes.ts';
import type { WorkerClient } from '../../worker/client.ts';
import type { DeltasticRequests } from '../../worker/protocol.ts';
import { formatNumber } from '../format.ts';
import { ignorable, messageOf } from './requests.ts';
import { usePages, useWindowedList } from './useWindowedList.ts';

/** Must match `.change-row` height in styles.css. */
const ROW_HEIGHT = 24;

/** The same words as the summary above the diff. */
const KINDS: Record<ChangeKind, { label: string; sign: string }> = {
  replace: { label: 'modified', sign: '~' },
  delete: { label: 'removed', sign: '−' },
  insert: { label: 'added', sign: '+' },
};

interface ChangesListProps {
  client: WorkerClient<DeltasticRequests>;
  count: number;
  /** the change shown in the diff (1-based), highlighted here */
  current: number | null;
  onSelect: (number: number) => void;
}

/**
 * "Changed values": every change in one line - what kind it is (modified, removed, added), where it is and only
 * what changed (the changed words with a little context), for an overview of large diffs. Filter by kind; windowed
 * like the diff; click a change to show it in the diff.
 */
export function ChangesList({ client, count, current, onSelect }: ChangesListProps) {
  const [filter, setFilter] = useState<ChangeFilter>('all');
  const [counts, setCounts] = useState<Record<ChangeKind, number> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const report = useCallback((reason: unknown) => {
    if (!ignorable(reason)) {
      setError(messageOf(reason));
    }
  }, []);

  useEffect(() => {
    client.request('changeCounts', {}).then(setCounts).catch(report);
  }, [client, report]);

  const total = filter === 'all' ? count : (counts?.[filter] ?? 0);
  const list = useWindowedList(total, ROW_HEIGHT);
  const fetchPage = useCallback(
    (from: number, pageCount: number) =>
      client
        .request('changes', { from, count: pageCount, filter }, { key: 'changes' })
        .then(({ from: start, entries }) => ({ from: start, items: entries })),
    [client, filter],
  );
  const cache = usePages<ChangeEntry>(filter, total, list.first, list.visibleRows, fetchPage, report);

  const { scrollToRow } = list;
  useEffect(() => {
    // in the full list, change n is row n - 1; in a filtered one the current change may not be listed at all
    if (current !== null && filter === 'all') {
      scrollToRow(current - 1, 'nearest');
    }
    // only when the current change changes, not on every scroll
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current]);

  const rows = [];
  for (let i = list.first; i < Math.min(total, list.first + list.visibleRows); i++) {
    const entry = cache.get(i);
    rows.push(
      entry ? (
        <ChangeRow key={i} entry={entry} current={entry.number === current} onSelect={onSelect} />
      ) : (
        <div key={i} className="change-row placeholder" />
      ),
    );
  }

  const chip = (value: ChangeFilter, label: string, chipCount: number | undefined) => (
    <button
      type="button"
      className={`chip${value === 'all' ? '' : ` ${value}`}`}
      aria-pressed={filter === value}
      disabled={chipCount === 0}
      onClick={() => {
        setFilter(value);
        if (list.scrollRef.current) {
          list.scrollRef.current.scrollTop = 0;
        }
      }}
    >
      {label} <span className="count">{chipCount === undefined ? '…' : formatNumber(chipCount)}</span>
    </button>
  );

  return (
    <section className="changes-list" aria-label="Changed values" data-testid="changes-list">
      <header>
        <h3>Changed values</h3>
        <div className="chips" role="group" aria-label="Show changes">
          {chip('all', 'All', count)}
          {chip('replace', `${KINDS.replace.sign} Modified`, counts?.replace)}
          {chip('delete', `${KINDS.delete.sign} Removed`, counts?.delete)}
          {chip('insert', `${KINDS.insert.sign} Added`, counts?.insert)}
        </div>
        <span className="note">click a change to show it above</span>
      </header>
      {error && <p className="error">{error}</p>}
      <div className="change-row head" aria-hidden="true">
        <span className="number">#</span>
        <span className="kind">Kind</span>
        <span className="lines">A</span>
        <span className="snippet">Original (A)</span>
        <span className="lines">B</span>
        <span className="snippet">Changed (B)</span>
      </div>
      <div
        className="changes-scroll"
        ref={list.scrollRef}
        tabIndex={0}
        aria-label="Changed values: arrow keys scroll, Tab moves through the changes, n / p jump between changes"
        data-testid="changes-scroll"
        onScroll={list.onScroll}
        style={{ '--content-height': `${list.naturalHeight}px` } as CSSProperties}
      >
        <div className="diff-viewport">
          <div style={{ transform: `translateY(${-list.offset}px)` }}>{rows}</div>
        </div>
        <div style={{ height: list.spacerHeight }} />
      </div>
    </section>
  );
}

function ChangeRow({
  entry,
  current,
  onSelect,
}: {
  entry: ChangeEntry;
  current: boolean;
  onSelect: (number: number) => void;
}) {
  const kind = KINDS[entry.kind];
  return (
    <button
      type="button"
      className={`change-row ${entry.kind}${current ? ' current' : ''}`}
      onClick={() => onSelect(entry.number)}
      aria-current={current ? 'true' : undefined}
    >
      <span className="number">{formatNumber(entry.number)}</span>
      <span className={`kind ${entry.kind}`}>
        {kind.sign} {kind.label}
      </span>
      <span className="lines">{lineRange(entry.aStart, entry.aEnd)}</span>
      <Snippet parts={entry.a} side="a" more={entry.aEnd - entry.aStart - 1} />
      <span className="lines">{lineRange(entry.bStart, entry.bEnd)}</span>
      <Snippet parts={entry.b} side="b" more={entry.bEnd - entry.bStart - 1} />
    </button>
  );
}

function lineRange(start: number, end: number): string {
  if (end <= start) {
    return '';
  }
  return end - start === 1 ? formatNumber(start + 1) : `${formatNumber(start + 1)}-${formatNumber(end)}`;
}

function Snippet({ parts, side, more }: { parts: SnippetPart[] | null; side: 'a' | 'b'; more: number }) {
  if (!parts) {
    return <span className={`snippet side-${side} empty`}>—</span>;
  }
  return (
    <span className={`snippet side-${side}`}>
      {parts.map((part, i) =>
        part.gap ? (
          <span key={i} className="gap">
            …
          </span>
        ) : part.changed ? (
          <mark key={i} className="word">
            {part.text}
          </mark>
        ) : (
          <span key={i}>{part.text}</span>
        ),
      )}
      {more > 0 && (
        <span className="more">
          {' '}
          +{formatNumber(more)} {more === 1 ? 'line' : 'lines'}
        </span>
      )}
    </span>
  );
}
