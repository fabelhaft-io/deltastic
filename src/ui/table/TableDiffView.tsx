import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type UIEvent } from 'react';
import { ROW } from '../../core/diff/table/diff.ts';
import { CELL, type TableCell, type TableColumnInfo, type TableRow } from '../../core/diff/table/view.ts';
import type { WorkerClient } from '../../worker/client.ts';
import type { DeltasticRequests, LayoutInfo } from '../../worker/protocol.ts';
import { formatNumber } from '../format.ts';
import { ignorable, messageOf } from '../text/requests.ts';
import { Ruler } from '../text/Ruler.tsx';
import { usePages, useWindowedList } from '../text/useWindowedList.ts';
import { SIGNS } from '../tree/kinds.ts';

/** Must match `.table-row` height and `.table-cell` width in styles.css. */
const ROW_HEIGHT = 24;
const COLUMN_WIDTH = 180;
const GUTTER_WIDTH = 96;
/** Columns fetched beyond the visible ones (and the step a fetched window moves by). */
const COLUMN_STEP = 10;

interface TableDiffViewProps {
  client: WorkerClient<DeltasticRequests>;
  columns: TableColumnInfo[];
  /** the change shown (1-based), scrolled to and highlighted */
  current: number | null;
  onSelect: (number: number) => void;
}

const CELL_CLASS: Record<number, string> = {
  [CELL.SAME]: '',
  [CELL.CHANGED]: ' changed',
  [CELL.ADDED]: ' added',
  [CELL.REMOVED]: ' removed',
  [CELL.IGNORED]: ' ignored',
};

/**
 * The merged table as a grid: B's rows and columns, with what only A has in between. Changed cells show the new
 * value with the old one, added rows / columns in blue, removed ones in red. Windowed in both directions; unchanged
 * rows are folded around the changes unless "all rows" is chosen.
 */
export function TableDiffView({ client, columns, current, onSelect }: TableDiffViewProps) {
  const [changesOnly, setChangesOnly] = useState(true);
  const [changedColumnsOnly, setChangedColumnsOnly] = useState(false);
  const [expanded, setExpanded] = useState<number[]>([]);
  const [layout, setLayout] = useState<LayoutInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const report = useCallback((reason: unknown) => {
    if (!ignorable(reason)) {
      setError(messageOf(reason));
    }
  }, []);

  useEffect(() => {
    client.request('tableLayout', { changesOnly, expanded }, { key: 'tableLayout' }).then(setLayout).catch(report);
  }, [client, changesOnly, expanded, report]);

  // the columns shown: all, or those with changes (and the key columns, to tell the rows apart)
  const shown = useMemo(() => {
    const indices = columns.map((_, index) => index);
    return changedColumnsOnly
      ? indices.filter((index) => {
          const column = columns[index] as TableColumnInfo;
          return column.changed > 0 || column.state !== 'same' || column.key;
        })
      : indices;
  }, [columns, changedColumnsOnly]);

  const total = layout?.totalRows ?? 0;
  const list = useWindowedList(total, ROW_HEIGHT);
  const [scrollLeft, setScrollLeft] = useState(0);
  const [width, setWidth] = useState(0);
  const { scrollRef, onScroll: onScrollTop } = list;
  useEffect(() => {
    const element = scrollRef.current;
    if (!element) {
      return;
    }
    const observer = new ResizeObserver(() => setWidth(element.clientWidth));
    observer.observe(element);
    return () => observer.disconnect();
  }, [scrollRef]);
  const onScroll = (event: UIEvent<HTMLDivElement>) => {
    onScrollTop(event);
    setScrollLeft(event.currentTarget.scrollLeft);
  };

  // the window of columns to fetch: the visible ones and some more, moved in steps so scrolling refetches rarely
  const firstVisible = Math.floor(scrollLeft / COLUMN_WIDTH);
  const visibleCount = Math.ceil(Math.max(0, width - GUTTER_WIDTH) / COLUMN_WIDTH) + 1;
  const windowStart = Math.max(0, Math.floor(firstVisible / COLUMN_STEP) * COLUMN_STEP - COLUMN_STEP);
  const windowEnd = Math.min(shown.length, windowStart + visibleCount + 3 * COLUMN_STEP);
  const fetched = useMemo(() => shown.slice(windowStart, windowEnd), [shown, windowStart, windowEnd]);

  const layoutId = layout?.layoutId ?? -1;
  const fetchPage = useCallback(
    (from: number, count: number) =>
      client
        .request('tableRows', { layoutId, from, count, columns: fetched }, { key: 'tableRows' })
        .then(({ from: start, rows }) => ({ from: start, items: rows })),
    [client, layoutId, fetched],
  );
  const cacheKey = `${layoutId} ${fetched.join(',')}`;
  const cache = usePages<TableRow>(cacheKey, total, list.first, list.visibleRows, layout ? fetchPage : null, report);

  // the current change: its row and column, scrolled into view once per change. A new layout (a fold opened,
  // "Changed rows only") locates it again for the highlight but doesn't scroll back to it.
  const [located, setLocated] = useState<{ number: number; row: number; column: number } | null>(null);
  const { scrollToRow } = list;
  // the latest scrolling helpers, read when the answer arrives: `scrollToRow` changes with every scrolled row and
  // must not re-run the effect (it would scroll back on every scroll)
  const latest = useRef({ scrollToRow, shown });
  useEffect(() => {
    latest.current = { scrollToRow, shown };
  });
  const scrolledTo = useRef<number | null>(null);
  useEffect(() => {
    if (current === null) {
      scrolledTo.current = null;
      return;
    }
    if (!layout) {
      return;
    }
    let active = true;
    client
      .request('tableLocate', { layoutId: layout.layoutId, number: current })
      .then((at) => {
        if (!at || !active) {
          return;
        }
        setLocated({ number: current, ...at });
        if (scrolledTo.current === current) {
          return;
        }
        scrolledTo.current = current;
        if (at.row >= 0) {
          latest.current.scrollToRow(at.row, 'nearest');
        }
        const position = latest.current.shown.indexOf(at.column);
        const element = scrollRef.current;
        if (position >= 0 && element) {
          const left = position * COLUMN_WIDTH;
          const right = left + COLUMN_WIDTH - (element.clientWidth - GUTTER_WIDTH);
          if (element.scrollLeft > left) {
            element.scrollLeft = left;
          } else if (element.scrollLeft < right) {
            element.scrollLeft = right;
          }
        }
      })
      .catch(report);
    return () => {
      active = false;
    };
  }, [client, current, layout, report, scrollRef]);

  const totalWidth = GUTTER_WIDTH + shown.length * COLUMN_WIDTH;
  const cellsOffset = windowStart * COLUMN_WIDTH - scrollLeft;
  const currentColumn = located && located.number === current ? located.column : null;
  const currentRow = located && located.number === current ? located.row : null;

  const header = (
    <div className="table-row table-head" role="row" aria-rowindex={1}>
      <span className="table-gutter" role="columnheader" aria-colindex={1}>
        row
      </span>
      <span className="table-cells" style={{ transform: `translateX(${cellsOffset}px)` }}>
        {fetched.map((index, i) => {
          const column = columns[index] as TableColumnInfo;
          const change = column.change;
          // an ignored column isn't a change, also if only one side has it (its cells show as ignored)
          const state = column.ignored ? 'same' : column.state;
          const sign = state === 'added' ? SIGNS.added : state === 'removed' ? SIGNS.removed : '';
          const title = `${column.name}${column.key ? ' (key)' : ''}${column.ignored ? ' (ignored)' : ''}${
            column.changed > 0 ? ` - ${formatNumber(column.changed)} changed` : ''
          }`;
          const className = `table-cell${state === 'same' ? '' : ` ${state}`}${
            column.ignored ? ' ignored' : ''
          }${currentColumn === index && currentRow === -1 ? ' current' : ''}`;
          return (
            <span
              key={index}
              className={className}
              role="columnheader"
              aria-colindex={windowStart + i + 2}
              title={title}
            >
              {change === null ? (
                <>
                  {column.key && <span className="key-mark">key </span>}
                  {column.name}
                  {column.changed > 0 && <span className="column-count"> ~{formatNumber(column.changed)}</span>}
                </>
              ) : (
                <button type="button" className="cell-button" onClick={() => onSelect(change)}>
                  {sign} {column.name}
                </button>
              )}
            </span>
          );
        })}
      </span>
    </div>
  );

  const rows = [];
  for (let i = list.first; i < Math.min(total, list.first + list.visibleRows); i++) {
    const row = cache.get(i);
    if (!row) {
      rows.push(<div key={i} className="table-row placeholder" role="row" aria-rowindex={i + 2} />);
    } else if (row.kind === 'fold') {
      const fold = row.fold;
      rows.push(
        <div key={i} className="table-row fold" role="row" aria-rowindex={i + 2}>
          <span role="cell">
            <button
              type="button"
              className="link"
              onClick={() => {
                // the button goes away with the fold: keep the keyboard focus in the rows
                scrollRef.current?.focus({ preventScroll: true });
                setExpanded((open) => [...open, fold]);
              }}
            >
              … {formatNumber(row.count)} unchanged {row.count === 1 ? 'row' : 'rows'}
            </button>
          </span>
        </div>,
      );
    } else {
      rows.push(
        <GridRow
          key={i}
          row={row}
          index={i + 2}
          columns={fetched}
          firstColumn={windowStart + 2}
          offset={cellsOffset}
          current={currentRow === i ? currentColumn : null}
          onSelect={onSelect}
        />,
      );
    }
  }

  return (
    <div className="table-view" data-testid="table-view">
      <div className="table-toolbar">
        <label>
          <input type="checkbox" checked={changesOnly} onChange={(event) => setChangesOnly(event.target.checked)} />{' '}
          Changed rows only
        </label>
        <label>
          <input
            type="checkbox"
            checked={changedColumnsOnly}
            onChange={(event) => setChangedColumnsOnly(event.target.checked)}
          />{' '}
          Changed columns only
        </label>
      </div>
      {error && <p className="error">{error}</p>}
      <div className="table-frame tree-body">
        <div className="table-grid" role="table" aria-rowcount={total + 1} aria-colcount={shown.length + 1}>
          {header}
          <div
            className="table-scroll"
            ref={list.scrollRef}
            role="rowgroup"
            tabIndex={0}
            aria-label="Rows: arrow keys scroll, n / p jump between changes"
            onScroll={onScroll}
            data-testid="table-scroll"
            style={{ '--content-height': `${list.naturalHeight}px` } as CSSProperties}
          >
            <div className="diff-viewport table-viewport">
              <div style={{ transform: `translateY(${-list.offset}px)` }}>{rows}</div>
            </div>
            <div style={{ height: list.spacerHeight, width: totalWidth }} />
          </div>
        </div>
        {layout && list.viewportHeight > 0 && (
          <div className="table-ruler">
            <Ruler
              load={(buckets) =>
                client.request('tableRuler', { layoutId: layout.layoutId, buckets }, { key: 'tableRuler' })
              }
              layout={layout}
              height={list.viewportHeight}
              first={list.first}
              visibleRows={list.fullRows}
              onJump={(row) => scrollToRow(row, 'third')}
              onError={report}
            />
          </div>
        )}
      </div>
    </div>
  );
}

const ROW_CLASS: Record<number, string> = {
  [ROW.SAME]: '',
  [ROW.CHANGED]: ' changed',
  [ROW.ADDED]: ' added',
  [ROW.REMOVED]: ' removed',
};

function GridRow({
  row,
  index,
  columns,
  firstColumn,
  offset,
  current,
  onSelect,
}: {
  row: TableRow & { kind: 'row' };
  /** aria-rowindex: 1-based, the header is 1 */
  index: number;
  columns: number[];
  /** aria-colindex of the first cell */
  firstColumn: number;
  offset: number;
  /** the merged column of the current change in this row (-1: the whole row), or null */
  current: number | null;
  onSelect: (number: number) => void;
}) {
  const number = row.b ?? row.a;
  const sign = row.state === ROW.ADDED ? SIGNS.added : row.state === ROW.REMOVED ? SIGNS.removed : '';
  const title = `A: ${row.a ?? '-'}, B: ${row.b ?? '-'}`;
  const change = row.change;
  return (
    <div
      className={`table-row${ROW_CLASS[row.state] ?? ''}${current === -1 ? ' current' : ''}`}
      role="row"
      aria-rowindex={index}
      aria-current={current === -1 ? 'true' : undefined}
    >
      <span className="table-gutter" role="rowheader" aria-colindex={1} title={title}>
        {change !== null && row.changedColumns.length === 0 ? (
          <button type="button" className="link" onClick={() => onSelect(change)}>
            {sign} {number}
          </button>
        ) : (
          number
        )}
      </span>
      <span className="table-cells" style={{ transform: `translateX(${offset}px)` }}>
        {row.cells.map((cell, i) => {
          const column = columns[i] as number;
          const at = row.changedColumns.indexOf(column);
          return (
            <GridCell
              key={column}
              cell={cell}
              index={firstColumn + i}
              current={current === column}
              onSelect={at >= 0 && change !== null ? () => onSelect(change + at) : null}
            />
          );
        })}
      </span>
    </div>
  );
}

function GridCell({
  cell,
  index,
  current,
  onSelect,
}: {
  cell: TableCell;
  /** aria-colindex */
  index: number;
  current: boolean;
  onSelect: (() => void) | null;
}) {
  const className = `table-cell${CELL_CLASS[cell.state] ?? ''}${current ? ' current' : ''}`;
  if (cell.state === CELL.CHANGED) {
    return (
      <span
        className={className}
        role="cell"
        aria-colindex={index}
        title={`${cell.old ?? ''} → ${cell.value}`}
        aria-current={current ? 'true' : undefined}
      >
        <button type="button" className="cell-button" onClick={onSelect ?? undefined}>
          <span className="old">{cell.old}</span>
          <span className="arrow" aria-label="changed to">
            →
          </span>
          <span className="new">{cell.value}</span>
        </button>
      </span>
    );
  }
  return (
    <span className={className} role="cell" aria-colindex={index} title={cell.value}>
      {cell.value}
    </span>
  );
}
