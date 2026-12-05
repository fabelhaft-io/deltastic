import { useCallback, useEffect, useState, type CSSProperties } from 'react';
import type { ChangeSelection } from '../../core/analyze/patterns.ts';
import type { TreeChangeKind } from '../../core/diff/tree/diff.ts';
import type { TreeChangeEntry, TreeChangeFilter } from '../../core/diff/tree/view.ts';
import type { WorkerClient } from '../../worker/client.ts';
import type { DeltasticRequests } from '../../worker/protocol.ts';
import { formatNumber } from '../format.ts';
import { ignorable, messageOf } from '../text/requests.ts';
import { usePages, useWindowedList } from '../text/useWindowedList.ts';
import { SIGNS } from './kinds.ts';

/** Must match `.tree-change` height in styles.css. */
const ROW_HEIGHT = 24;

interface TreeChangesListProps {
  client: WorkerClient<DeltasticRequests>;
  count: number;
  current: number | null;
  onSelect: (number: number) => void;
  /** a pattern group or a path (`kind` null): only its changes are listed (instead of the kind filter) */
  group: ChangeSelection | null;
  onClearGroup: () => void;
}

/** Every change as one line: kind, path, old and new value. Filter by kind; click one to show it in the tree. */
export function TreeChangesList({ client, count, current, onSelect, group, onClearGroup }: TreeChangesListProps) {
  const [filter, setFilter] = useState<TreeChangeFilter>('all');
  const [counts, setCounts] = useState<Record<TreeChangeKind, number> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const report = useCallback((reason: unknown) => {
    if (!ignorable(reason)) {
      setError(messageOf(reason));
    }
  }, []);

  useEffect(() => {
    client.request('treeCounts', {}).then(setCounts).catch(report);
  }, [client, report]);

  const total = group ? group.count : filter === 'all' ? count : (counts?.[filter] ?? 0);
  const groupId = group?.id ?? null;
  const list = useWindowedList(total, ROW_HEIGHT);
  const fetchPage = useCallback(
    (from: number, pageCount: number) =>
      client
        .request('treeChanges', { from, count: pageCount, filter, group: groupId }, { key: 'treeChanges' })
        .then(({ from: start, entries }) => ({ from: start, items: entries })),
    [client, filter, groupId],
  );
  const cacheKey = groupId === null ? filter : `group ${groupId}`;
  const cache = usePages<TreeChangeEntry>(cacheKey, total, list.first, list.visibleRows, fetchPage, report);

  // a newly chosen group is listed from its start
  const { scrollRef } = list;
  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = 0;
    }
  }, [groupId, scrollRef]);

  const { scrollToRow } = list;
  useEffect(() => {
    if (current !== null && filter === 'all' && groupId === null) {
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
        <button
          key={i}
          type="button"
          className={`tree-change ${entry.kind}${entry.number === current ? ' current' : ''}`}
          aria-current={entry.number === current ? 'true' : undefined}
          onClick={() => onSelect(entry.number)}
        >
          <span className="number">{formatNumber(entry.number)}</span>
          <span className={`kind ${entry.kind}`}>
            {SIGNS[entry.kind]} {entry.kind}
          </span>
          <span className="path" title={entry.display}>
            {entry.display}
          </span>
          <span className={`value side-a${entry.a === null ? ' empty' : ''}`}>
            {entry.kind === 'moved' ? entry.from : (entry.a ?? '—')}
          </span>
          <span className={`value side-b${entry.b === null ? ' empty' : ''}`}>
            {entry.kind === 'moved' ? 'moved here' : (entry.b ?? '—')}
          </span>
        </button>
      ) : (
        <div key={i} className="tree-change placeholder" />
      ),
    );
  }

  const chip = (value: TreeChangeFilter, label: string, chipCount: number | undefined) => (
    <button
      type="button"
      className={`chip${value === 'all' ? '' : ` ${value}`}`}
      aria-pressed={!group && filter === value}
      disabled={chipCount === 0}
      onClick={() => {
        setFilter(value);
        onClearGroup();
        if (list.scrollRef.current) {
          list.scrollRef.current.scrollTop = 0;
        }
      }}
    >
      {label} <span className="count">{chipCount === undefined ? '…' : formatNumber(chipCount)}</span>
    </button>
  );

  return (
    <section className="changes-list tree-changes" aria-label="Changes" data-testid="tree-changes">
      <header>
        <h3>Changes</h3>
        <div className="chips" role="group" aria-label="Show changes">
          {chip('all', 'All', count)}
          {chip('changed', `${SIGNS.changed} Changed`, counts?.changed)}
          {chip('added', `${SIGNS.added} Added`, counts?.added)}
          {chip('removed', `${SIGNS.removed} Removed`, counts?.removed)}
          {chip('moved', `${SIGNS.moved} Moved`, counts?.moved)}
          {group && (
            <button
              type="button"
              className="chip pattern-chip"
              aria-pressed="true"
              title="Show all changes again"
              onClick={onClearGroup}
            >
              {group.kind ? `${SIGNS[group.kind]} ` : 'at and below '}
              {group.display} <span className="count">{formatNumber(group.count)}</span>{' '}
              <span aria-hidden="true">✕</span>
              <span className="visually-hidden"> (clear)</span>
            </button>
          )}
        </div>
        <span className="note">click a change to show it in the tree</span>
      </header>
      {error && <p className="error">{error}</p>}
      <div className="tree-change head" aria-hidden="true">
        <span className="number">#</span>
        <span className="kind">Kind</span>
        <span className="path">Path</span>
        <span className="value">Original (A)</span>
        <span className="value">Changed (B)</span>
      </div>
      <div
        className="changes-scroll"
        ref={list.scrollRef}
        tabIndex={0}
        aria-label="Changes: arrow keys scroll, Tab moves through the changes, n / p jump between changes"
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
