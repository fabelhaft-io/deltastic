import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import type { TreeRow } from '../../core/diff/tree/view.ts';
import type { WorkerClient } from '../../worker/client.ts';
import type { DeltasticRequests, LayoutInfo } from '../../worker/protocol.ts';
import { formatNumber } from '../format.ts';
import { ignorable, messageOf } from '../text/requests.ts';
import { Ruler } from '../text/Ruler.tsx';
import { usePages, useWindowedList } from '../text/useWindowedList.ts';
import { SIGNS } from './kinds.ts';

/** Must match `.tree-row` height in styles.css. */
const ROW_HEIGHT = 24;
const INDENT = 18;

interface TreeDiffViewProps {
  client: WorkerClient<DeltasticRequests>;
  /** the change shown (1-based), revealed and highlighted */
  current: number | null;
  onSelect: (number: number) => void;
}

/**
 * The tree collapsed to the changes: only the paths that lead to a change, each branch with the number of changes
 * below it and of the members left out. Branches open and close; windowed like the text diff.
 */
export function TreeDiffView({ client, current, onSelect }: TreeDiffViewProps) {
  const [collapsed, setCollapsed] = useState<number[]>([]);
  const [layout, setLayout] = useState<LayoutInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const report = useCallback((reason: unknown) => {
    if (!ignorable(reason)) {
      setError(messageOf(reason));
    }
  }, []);

  useEffect(() => {
    client.request('treeLayout', { collapsed }, { key: 'treeLayout' }).then(setLayout).catch(report);
  }, [client, collapsed, report]);

  const total = layout?.totalRows ?? 0;
  const list = useWindowedList(total, ROW_HEIGHT);
  const layoutId = layout?.layoutId ?? -1;
  const fetchPage = useCallback(
    (from: number, count: number) =>
      client
        .request('treeRows', { layoutId, from, count }, { key: 'treeRows' })
        .then(({ from: start, rows }) => ({ from: start, items: rows })),
    [client, layoutId],
  );
  const cache = usePages<TreeRow>(layoutId, total, list.first, list.visibleRows, layout ? fetchPage : null, report);

  // reveal the current change: open its ancestors, then scroll to its row in the new layout
  const pendingNode = useRef<number | null>(null);
  const [reveal, setReveal] = useState(0);
  useEffect(() => {
    if (current === null) {
      return;
    }
    client
      .request('treeNodeOf', { number: current })
      .then((found) => {
        if (!found) {
          return;
        }
        pendingNode.current = found.node;
        setCollapsed((closed) => {
          const open = closed.filter((node) => !found.ancestors.includes(node));
          return open.length === closed.length ? closed : open;
        });
        // the layout may not change: try right away as well
        setReveal((count) => count + 1);
      })
      .catch(report);
  }, [client, current, report]);
  const { scrollToRow } = list;
  useEffect(() => {
    const node = pendingNode.current;
    if (node === null || !layout) {
      return;
    }
    client
      .request('treeRowOf', { layoutId: layout.layoutId, node })
      .then((row) => {
        if (row >= 0) {
          pendingNode.current = null;
          scrollToRow(row, 'nearest');
        }
      })
      .catch(report);
  }, [client, layout, reveal, scrollToRow, report]);

  const toggle = (node: number) =>
    setCollapsed((closed) => (closed.includes(node) ? closed.filter((n) => n !== node) : [...closed, node]));

  const rows = [];
  for (let i = list.first; i < Math.min(total, list.first + list.visibleRows); i++) {
    const row = cache.get(i);
    rows.push(
      row ? (
        <TreeRowView
          key={i}
          row={row}
          current={row.change !== null && row.change === current}
          onToggle={toggle}
          onSelect={onSelect}
        />
      ) : (
        <div key={i} className="tree-row placeholder" />
      ),
    );
  }

  return (
    <div className="tree-view" data-testid="tree-view">
      {error && <p className="error">{error}</p>}
      <div className="tree-body">
        <div
          className="tree-scroll"
          ref={list.scrollRef}
          tabIndex={0}
          aria-label="Changes as a tree: arrow keys scroll, n / p jump between changes"
          onScroll={list.onScroll}
          data-testid="tree-scroll"
          style={{ '--content-height': `${list.naturalHeight}px` } as CSSProperties}
        >
          <div className="diff-viewport">
            <div style={{ transform: `translateY(${-list.offset}px)` }}>{rows}</div>
          </div>
          <div style={{ height: list.spacerHeight }} />
        </div>
        {layout && list.viewportHeight > 0 && (
          <Ruler
            load={(buckets) =>
              client.request('treeRuler', { layoutId: layout.layoutId, buckets }, { key: 'treeRuler' })
            }
            layout={layout}
            height={list.viewportHeight}
            first={list.first}
            visibleRows={list.fullRows}
            onJump={(row) => scrollToRow(row, 'third')}
            onError={report}
          />
        )}
      </div>
    </div>
  );
}

function TreeRowView({
  row,
  current,
  onToggle,
  onSelect,
}: {
  row: TreeRow;
  current: boolean;
  onToggle: (node: number) => void;
  onSelect: (number: number) => void;
}) {
  const style = { paddingLeft: row.depth * INDENT };
  if (row.kind === 'unchanged') {
    return (
      <div className="tree-row unchanged" style={style}>
        <span className="expander" />… {formatNumber(row.count)} unchanged
      </div>
    );
  }
  const change = row.change;
  return (
    <div
      className={`tree-row ${row.kind}${current ? ' current' : ''}`}
      style={style}
      aria-current={current ? 'true' : undefined}
    >
      {row.expandable ? (
        <button
          type="button"
          className="expander"
          aria-expanded={row.expanded}
          aria-label={`${row.expanded ? 'Collapse' : 'Expand'} ${row.label}`}
          onClick={() => onToggle(row.node)}
        >
          {row.expanded ? '▾' : '▸'}
        </button>
      ) : (
        <span className="expander" />
      )}
      {change === null ? (
        <span className="label">{row.label}</span>
      ) : (
        <button type="button" className="label link" onClick={() => onSelect(change)}>
          <span className="sign" aria-hidden="true">
            {row.kind === 'branch' ? '' : SIGNS[row.kind]}
          </span>{' '}
          {row.label}
        </button>
      )}
      <RowValue row={row} />
    </div>
  );
}

function RowValue({ row }: { row: TreeRow }) {
  switch (row.kind) {
    case 'branch':
      return (
        <span className="count">
          {formatNumber(row.count)} {row.count === 1 ? 'change' : 'changes'}
        </span>
      );
    case 'changed':
      return (
        <span className="values">
          <span className="value side-a">{row.a}</span>
          <span className="arrow" aria-label="changed to">
            →
          </span>
          <span className="value side-b">{row.b}</span>
        </span>
      );
    case 'added':
      return <span className="value side-b">{row.b}</span>;
    case 'removed':
      return <span className="value side-a">{row.a}</span>;
    case 'moved':
      return <span className="moved-from">moved from {row.from}</span>;
    default:
      return null;
  }
}
