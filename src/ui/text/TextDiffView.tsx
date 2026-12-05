import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type WheelEvent,
} from 'react';
import type { TextSummary } from '../../core/diff/text/compare.ts';
import { ROW_MAX_CHARS, type Row, type ViewMode } from '../../core/diff/text/layout.ts';
import type { WorkerClient } from '../../worker/client.ts';
import type { DeltasticRequests, LayoutInfo, LocatedHit } from '../../worker/protocol.ts';
import { formatNumber } from '../format.ts';
import { ChangesList } from './ChangesList.tsx';
import { DiffRow, type HitCell } from './DiffRow.tsx';
import { findAll, type SearchTerm } from './highlight.ts';
import { LineDetail, type Selection } from './LineDetail.tsx';
import { ignorable, messageOf } from './requests.ts';
import { Ruler } from './Ruler.tsx';
import { SearchBar, type AppliedSearch } from './SearchBar.tsx';
import { usePages, useWindowedList } from './useWindowedList.ts';

/** Must match `.row` height in styles.css. */
export const ROW_HEIGHT = 20;
/** Unchanged lines shown around each change. */
const CONTEXT = 3;
/** Characters scrolled per arrow key press. */
const ARROW_CHARS = 8;

interface TextDiffViewProps {
  client: WorkerClient<DeltasticRequests>;
  summary: TextSummary;
}

type SearchTarget = { index: number } | { row: number; direction: 'next' | 'previous' };

/**
 * The text diff, windowed: the worker owns the rows, this view requests only the visible ones (CLAUDE.md,
 * "Streaming view") and never holds the files.
 */
export function TextDiffView({ client, summary }: TextDiffViewProps) {
  const [mode, setMode] = useState<ViewMode>('split');
  const [showAll, setShowAll] = useState(false);
  const [expanded, setExpanded] = useState<number[]>([]);
  const [layout, setLayout] = useState<LayoutInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cursor, setCursor] = useState<number | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [currentChange, setCurrentChange] = useState<number | null>(null);
  const [search, setSearch] = useState<AppliedSearch | null>(null);
  const [currentHit, setCurrentHit] = useState<LocatedHit | null>(null);
  // the hit the last step went to, before it is shown: quick steps add up instead of starting from the same hit
  const stepIndex = useRef<number | null>(null);
  /** a search hit to show once the layout with its fold expanded has arrived */
  const pendingHit = useRef<number | null>(null);
  /** the last jump (change, search hit, changes list): `n` / `p` continue from it unless the user scrolled */
  const lastJump = useRef<{ row: number; scrollTop: number } | null>(null);

  const report = useCallback((reason: unknown) => {
    if (!ignorable(reason)) {
      setError(messageOf(reason));
    }
  }, []);

  // --- layout -----------------------------------------------------------------------------------------------
  useEffect(() => {
    let active = true;
    client
      .request('layout', { mode, context: showAll ? null : CONTEXT, expanded }, { key: 'layout' })
      .then((info) => active && setLayout(info))
      .catch(report);
    return () => {
      active = false;
    };
  }, [client, mode, showAll, expanded, report]);

  /** Mode and "show all" renumber all rows: row-based state starts over. */
  const resetRows = () => {
    setCursor(null);
    setCurrentHit(null);
    stepIndex.current = null;
    setCurrentChange(null);
    lastJump.current = null;
  };

  // --- scrolling and rows -----------------------------------------------------------------------------------
  const total = layout?.totalRows ?? 0;
  const list = useWindowedList(total, ROW_HEIGHT);
  const { first, fullRows, visibleRows, scrollToRow, scrollRef } = list;
  const layoutId = layout?.layoutId ?? -1;
  const fetchRows = useCallback(
    (from: number, count: number) =>
      client
        .request('rows', { layoutId, from, count }, { key: 'rows' })
        .then(({ from: start, rows }) => ({ from: start, items: rows })),
    [client, layoutId],
  );
  const cache = usePages<Row>(layoutId, total, first, visibleRows, layout ? fetchRows : null, report);

  const jumpTo = useCallback(
    (row: number) => {
      const top = scrollToRow(row, 'third');
      lastJump.current = top === null ? null : { row, scrollTop: top };
      setCursor(row);
    },
    [scrollToRow],
  );

  // --- changes ----------------------------------------------------------------------------------------------
  const navigate = useCallback(
    async (direction: 'next' | 'previous') => {
      if (!layout || layout.changes === 0) {
        return;
      }
      const element = scrollRef.current;
      const jump = lastJump.current;
      // after a jump, continue from there; after scrolling, from what is in view
      const reference =
        jump && element && Math.abs(element.scrollTop - jump.scrollTop) < 1
          ? jump.row
          : first === 0 && direction === 'next'
            ? -1
            : first + Math.floor(fullRows / 3);
      try {
        const target = await client.request(
          'navigate',
          { layoutId: layout.layoutId, row: reference, direction },
          { key: 'navigate' },
        );
        if (target) {
          jumpTo(target.row);
          setCurrentChange(target.number);
        }
      } catch (reason) {
        report(reason);
      }
    },
    [client, layout, first, fullRows, jumpTo, report, scrollRef],
  );

  const showChange = useCallback(
    async (number: number) => {
      if (!layout) {
        return;
      }
      try {
        const row = await client.request('changeRow', { layoutId: layout.layoutId, number }, { key: 'navigate' });
        if (row !== null) {
          jumpTo(row);
          setCurrentChange(number);
          scrollRef.current?.focus({ preventScroll: true });
        }
      } catch (reason) {
        report(reason);
      }
    },
    [client, layout, jumpTo, report, scrollRef],
  );

  // --- search -----------------------------------------------------------------------------------------------
  const showHit = useCallback(
    (hit: LocatedHit) => {
      const folded = hit.folded;
      if (folded !== null) {
        // expand the fold, then show the hit in the new layout (see the effect below)
        pendingHit.current = hit.index;
        setExpanded((current) => [...current, folded]);
        return;
      }
      setCurrentHit(hit);
      jumpTo(hit.row);
    },
    [jumpTo],
  );

  const requestHit = useCallback(
    (target: SearchTarget) =>
      layout && search
        ? client.request(
            'searchHit',
            { layoutId: layout.layoutId, searchId: search.searchId, target },
            { key: 'searchHit' },
          )
        : Promise.resolve(null),
    [client, layout, search],
  );

  useEffect(() => {
    const index = pendingHit.current;
    if (index === null) {
      return;
    }
    pendingHit.current = null;
    requestHit({ index })
      .then((hit) => hit && showHit(hit))
      .catch(report);
  }, [requestHit, showHit, report]);

  const step = useCallback(
    async (direction: 'next' | 'previous') => {
      if (!search || search.total === 0) {
        return;
      }
      try {
        let hit: LocatedHit | null;
        const from = stepIndex.current ?? currentHit?.index ?? null;
        if (from !== null) {
          const delta = direction === 'next' ? 1 : -1;
          stepIndex.current = (from + delta + search.total) % search.total;
          hit = await requestHit({ index: stepIndex.current });
        } else {
          // the first step starts at the cursor or the top of the view, and wraps around
          hit =
            (await requestHit({ row: cursor ?? first, direction })) ??
            (await requestHit({ index: direction === 'next' ? 0 : search.total - 1 }));
          stepIndex.current ??= hit?.index ?? null;
        }
        if (hit) {
          showHit(hit);
        }
      } catch (reason) {
        report(reason);
      }
    },
    [search, currentHit, cursor, first, requestHit, showHit, report],
  );

  const onSearch = useCallback((applied: AppliedSearch | null) => {
    setSearch(applied);
    setCurrentHit(null);
    stepIndex.current = null;
    pendingHit.current = null;
  }, []);

  const term: SearchTerm | null = search && search.total > 0 ? search : null;

  // --- horizontal scrolling ---------------------------------------------------------------------------------
  const hScrollRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLSpanElement>(null);
  const [scrollX, setScrollX] = useState(0);
  const [metrics, setMetrics] = useState({ charWidth: 8, column: 0, widest: 0 });
  const widestSeen = useRef({ layoutId: -1, width: 0 });

  // after every render: measure the visible lines (cheap: ~60 rows) and the width of a text column. No deps on
  // purpose - the rendered rows change on every scroll; setMetrics keeps the old object if nothing changed.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const scroll = scrollRef.current;
    const measure = measureRef.current;
    if (!scroll || !measure) {
      return;
    }
    const charWidth = measure.getBoundingClientRect().width / 10 || 8;
    if (widestSeen.current.layoutId !== layoutId) {
      widestSeen.current = { layoutId, width: 0 };
    }
    for (const content of scroll.querySelectorAll<HTMLElement>('.text .content')) {
      widestSeen.current.width = Math.max(widestSeen.current.width, content.scrollWidth);
    }
    const column = scroll.querySelector<HTMLElement>('.row.line .text')?.clientWidth ?? 0;
    const longest = Math.min(Math.max(summary.a.longestLine, summary.b.longestLine), ROW_MAX_CHARS + 40);
    const widest = Math.max(longest * charWidth, widestSeen.current.width);
    setMetrics((old) =>
      old.charWidth === charWidth && old.column === column && old.widest === widest
        ? old
        : { charWidth, column, widest },
    );
  });

  const maxScrollX =
    metrics.column > 0 ? Math.max(0, Math.ceil(metrics.widest + 2 * metrics.charWidth - metrics.column)) : 0;
  useEffect(() => {
    if (maxScrollX === 0) {
      setScrollX(0);
    }
  }, [maxScrollX]);

  const scrollXBy = (delta: number) => {
    if (hScrollRef.current) {
      hScrollRef.current.scrollLeft += delta;
    }
  };

  // bring the current search hit into view horizontally once its row is loaded
  const hitRow = currentHit ? cache.get(currentHit.row) : undefined;
  useEffect(() => {
    const element = hScrollRef.current;
    if (!currentHit || !hitRow || hitRow.type !== 'line' || !term || !element) {
      return;
    }
    const line = currentHit.side === 'b' ? hitRow.b : (hitRow.a ?? hitRow.b);
    const at = line ? findAll(line.text, term)[0] : undefined;
    if (at === undefined) {
      return;
    }
    const left = at * metrics.charWidth;
    const right = (at + term.query.length) * metrics.charWidth;
    if (left < element.scrollLeft || right > element.scrollLeft + metrics.column) {
      element.scrollLeft = Math.max(0, left - metrics.column / 3);
    }
  }, [currentHit, hitRow, term, metrics]);

  // --- cursor, selection, keyboard --------------------------------------------------------------------------
  const activate = useCallback(
    (index: number, row: Row) => {
      setCursor(index);
      if (row.type === 'fold') {
        // a clicked fold button goes away with the fold: keep the keyboard focus in the diff
        scrollRef.current?.focus({ preventScroll: true });
        setExpanded((current) => [...current, row.block]);
        return;
      }
      setSelection({ a: row.a?.index ?? null, b: row.b?.index ?? null });
      setDetailOpen(true);
    },
    [scrollRef],
  );

  // the open detail panel follows the cursor
  const cursorRow = cursor === null ? undefined : cache.get(cursor);
  useEffect(() => {
    if (detailOpen && cursorRow?.type === 'line') {
      const next = { a: cursorRow.a?.index ?? null, b: cursorRow.b?.index ?? null };
      setSelection((old) => (old && old.a === next.a && old.b === next.b ? old : next));
    }
  }, [detailOpen, cursorRow]);

  const moveCursor = (to: number) => {
    const row = Math.max(0, Math.min(total - 1, to));
    setCursor(row);
    scrollToRow(row, 'nearest');
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (total === 0 || event.altKey || event.ctrlKey || event.metaKey) {
      return;
    }
    const at = cursor ?? first;
    switch (event.key) {
      case 'ArrowDown':
        moveCursor(cursor === null ? first : cursor + 1);
        break;
      case 'ArrowUp':
        moveCursor(cursor === null ? first : cursor - 1);
        break;
      case 'PageDown':
        moveCursor(at + fullRows);
        break;
      case 'PageUp':
        moveCursor(at - fullRows);
        break;
      case 'Home':
        moveCursor(0);
        break;
      case 'End':
        moveCursor(total - 1);
        break;
      case 'ArrowRight':
        scrollXBy(ARROW_CHARS * metrics.charWidth);
        break;
      case 'ArrowLeft':
        scrollXBy(-ARROW_CHARS * metrics.charWidth);
        break;
      case 'Enter': {
        const row = cursor === null ? undefined : cache.get(cursor);
        if (cursor === null || !row) {
          return;
        }
        if (row.type === 'line' && detailOpen) {
          setDetailOpen(false);
        } else {
          activate(cursor, row);
        }
        break;
      }
      case 'Escape':
        if (!detailOpen) {
          return;
        }
        setDetailOpen(false);
        break;
      default:
        return;
    }
    event.preventDefault();
  };

  const onWheel = (event: WheelEvent<HTMLDivElement>) => {
    const dx = event.deltaX !== 0 ? event.deltaX : event.shiftKey ? event.deltaY : 0;
    if (dx !== 0) {
      scrollXBy(dx);
    }
  };

  const searchInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      const target = event.target instanceof HTMLElement ? event.target : null;
      // Ctrl+F inside the diff: the browser's find can't see rows that aren't rendered
      if ((event.ctrlKey || event.metaKey) && event.key === 'f' && target?.closest('.text-diff')) {
        event.preventDefault();
        searchInput.current?.focus();
        searchInput.current?.select();
        return;
      }
      if (event.key === 'F3') {
        event.preventDefault();
        void step(event.shiftKey ? 'previous' : 'next');
        return;
      }
      if (event.altKey || event.ctrlKey || event.metaKey || target?.closest('input, textarea, select')) {
        return;
      }
      if (event.key === 'n') {
        void navigate('next');
      } else if (event.key === 'p') {
        void navigate('previous');
      } else if (event.key === '/') {
        event.preventDefault();
        searchInput.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [navigate, step]);

  // --- render -----------------------------------------------------------------------------------------------
  const digits = String(Math.max(summary.a.lines, summary.b.lines, 1)).length;
  const style = {
    '--number-width': `${digits + 1}ch`,
    '--content-height': `${list.naturalHeight}px`,
  } as CSSProperties;
  const rows = [];
  for (let index = first; index < Math.min(total, first + visibleRows); index++) {
    const row = cache.get(index);
    rows.push(
      <DiffRow
        key={index}
        index={index}
        row={row}
        mode={mode}
        cursor={index === cursor}
        search={term}
        currentHit={hitCell(row, currentHit)}
        onActivate={activate}
      />,
    );
  }

  return (
    <div className="text-diff" style={style}>
      <div className="diff-toolbar">
        <div className="segmented" role="group" aria-label="Layout">
          <button
            type="button"
            aria-pressed={mode === 'split'}
            onClick={() => {
              setMode('split');
              resetRows();
            }}
          >
            Side by side
          </button>
          <button
            type="button"
            aria-pressed={mode === 'unified'}
            onClick={() => {
              setMode('unified');
              resetRows();
            }}
          >
            Unified
          </button>
        </div>
        <label>
          <input
            type="checkbox"
            checked={showAll}
            onChange={(event) => {
              setShowAll(event.target.checked);
              setExpanded([]);
              resetRows();
            }}
          />{' '}
          Show all lines
        </label>
        <SearchBar
          client={client}
          inputRef={searchInput}
          applied={search}
          current={currentHit ? currentHit.index + 1 : null}
          onApplied={onSearch}
          onStep={(direction) => void step(direction)}
          onError={report}
          onLeave={() => scrollRef.current?.focus()}
        />
        <div className="navigation">
          <button
            type="button"
            disabled={!layout?.changes}
            onClick={() => void navigate('previous')}
            title="Previous change (p)"
            aria-label="Previous change"
          >
            ↑ Previous
          </button>
          <span className="position" data-testid="change-position">
            {layout?.changes
              ? currentChange
                ? `Change ${formatNumber(currentChange)} of ${formatNumber(layout.changes)}`
                : `${formatNumber(layout.changes)} ${layout.changes === 1 ? 'change' : 'changes'}`
              : 'No changes'}
          </span>
          <button
            type="button"
            disabled={!layout?.changes}
            onClick={() => void navigate('next')}
            title="Next change (n)"
            aria-label="Next change"
          >
            ↓ Next
          </button>
        </div>
      </div>

      {error && <p className="error">{error}</p>}

      <div className="diff-body">
        <div className="diff-main">
          <div
            className={`diff-scroll ${mode}`}
            ref={scrollRef}
            tabIndex={0}
            aria-label="Differences: arrow keys move, Enter shows the full line, n / p jump between changes"
            data-testid="diff-scroll"
            onScroll={list.onScroll}
            onKeyDown={onKeyDown}
            onWheel={onWheel}
          >
            <span className="measure" ref={measureRef} aria-hidden="true">
              0000000000
            </span>
            <div className="diff-viewport">
              <div
                className="diff-rows"
                style={{ transform: `translateY(${-list.offset}px)`, '--scroll-x': `${scrollX}px` } as CSSProperties}
              >
                {rows}
              </div>
            </div>
            <div style={{ height: list.spacerHeight }} />
          </div>
          {maxScrollX > 0 && (
            <div
              className="diff-hscroll"
              ref={hScrollRef}
              data-testid="diff-hscroll"
              aria-hidden="true"
              onScroll={(event) => setScrollX(event.currentTarget.scrollLeft)}
            >
              <div style={{ width: `calc(100% + ${maxScrollX}px)` }} />
            </div>
          )}
        </div>
        {layout && list.viewportHeight > 0 && (
          <Ruler
            load={(buckets) => client.request('ruler', { layoutId: layout.layoutId, buckets }, { key: 'ruler' })}
            layout={layout}
            height={list.viewportHeight}
            first={first}
            visibleRows={fullRows}
            onJump={(row) => {
              lastJump.current = null;
              scrollToRow(row, 'third');
            }}
            onError={report}
          />
        )}
      </div>

      {detailOpen && selection && (
        <LineDetail client={client} selection={selection} onClose={() => setDetailOpen(false)} />
      )}

      {summary.stats.changes > 0 && (
        <ChangesList
          client={client}
          count={summary.stats.changes}
          current={currentChange}
          onSelect={(number) => void showChange(number)}
        />
      )}
    </div>
  );
}

/** Which text cell of `row` shows the current search hit. */
function hitCell(row: Row | undefined, hit: LocatedHit | null): HitCell {
  if (!row || row.type !== 'line' || !hit) {
    return null;
  }
  if (hit.side === 'both') {
    return row.a !== null && row.a.index === hit.a ? 'both' : null;
  }
  if (hit.side === 'a') {
    return row.a !== null && row.a.index === hit.a ? 'a' : null;
  }
  return row.b !== null && row.b.index === hit.b ? 'b' : null;
}
