import { useCallback, useEffect, useMemo, useRef, useState, type UIEvent } from 'react';
import { useElementHeight } from './useElementHeight.ts';

/** Browsers cap element heights (~17 M px in Firefox); above this the scrollbar is scaled. */
const MAX_SCROLL_HEIGHT = 8_000_000;

export type ScrollAlign = 'third' | 'nearest';

/**
 * Scrolling for a windowed list with fixed row height: which rows are visible, and how to scroll to one. The list
 * renders a sticky viewport (rows shifted by `-offset`) plus a spacer of `spacerHeight` inside `scrollRef`.
 */
export function useWindowedList(total: number, rowHeight: number) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const viewportHeight = useElementHeight(scrollRef);
  const [scrollTop, setScrollTop] = useState(0);

  const naturalHeight = total * rowHeight;
  const scaled = naturalHeight > MAX_SCROLL_HEIGHT;
  const scrollHeight = Math.min(naturalHeight, MAX_SCROLL_HEIGHT);
  const fullRows = Math.max(1, Math.floor(viewportHeight / rowHeight));
  const maxScrollTop = Math.max(0, scrollHeight - viewportHeight);
  const maxFirst = Math.max(0, total - fullRows);
  const firstFloat = scaled ? (maxScrollTop > 0 ? (scrollTop / maxScrollTop) * maxFirst : 0) : scrollTop / rowHeight;
  const first = Math.max(0, Math.min(Math.floor(firstFloat), maxFirst));
  const offset = (firstFloat - first) * rowHeight;

  /** Scrolls so `row` is visible: a third down the viewport, or (`nearest`) only as far as needed. */
  const scrollToRow = useCallback(
    (row: number, align: ScrollAlign = 'third'): number | null => {
      const element = scrollRef.current;
      if (!element) {
        return null;
      }
      const target = scrollTopForRow(row, align, { firstFloat, fullRows, maxFirst, scaled, maxScrollTop, rowHeight });
      if (target !== null) {
        element.scrollTop = target;
      }
      return element.scrollTop;
    },
    [firstFloat, fullRows, maxFirst, scaled, maxScrollTop, rowHeight],
  );

  const onScroll = useCallback((event: UIEvent<HTMLElement>) => setScrollTop(event.currentTarget.scrollTop), []);

  return {
    scrollRef,
    viewportHeight,
    /** first visible row */
    first,
    /** pixels the first row is scrolled out of view */
    offset,
    /** rows that fit completely */
    fullRows,
    /** rows to render (partly visible ones included) */
    visibleRows: fullRows + 2,
    naturalHeight,
    spacerHeight: Math.max(0, scrollHeight - viewportHeight),
    onScroll,
    scrollToRow,
  };
}

export interface WindowMetrics {
  /** the first visible row with its fraction (the part scrolled out of view) */
  firstFloat: number;
  fullRows: number;
  maxFirst: number;
  scaled: boolean;
  maxScrollTop: number;
  rowHeight: number;
}

/**
 * The scrollTop that shows `row` (null: it is fully visible already, for `nearest`). A whole number, rounded so the
 * row ends up inside the viewport: in a scaled list one pixel is a fraction of a row, and a target rounded the
 * wrong way would leave the row just below (moving down) or above (moving up) the viewport.
 */
export function scrollTopForRow(row: number, align: ScrollAlign, metrics: WindowMetrics): number | null {
  const { firstFloat, fullRows, maxFirst, scaled, maxScrollTop, rowHeight } = metrics;
  const EPSILON = 1e-6;
  let top: number;
  let round: (value: number) => number;
  if (align === 'third') {
    top = row - Math.floor(fullRows / 3);
    round = Math.round;
  } else if (row < firstFloat - EPSILON) {
    top = row;
    round = Math.floor;
  } else if (row + 1 > firstFloat + fullRows + EPSILON) {
    top = row - fullRows + 1;
    round = Math.ceil;
  } else {
    return null;
  }
  top = Math.max(0, Math.min(top, maxFirst));
  const exact = scaled ? (maxFirst > 0 ? (top / maxFirst) * maxScrollTop : 0) : top * rowHeight;
  return round(exact);
}

export interface Page<T> {
  from: number;
  items: T[];
}

/** Rows kept per cache at most; rows far from the visible ones are dropped and fetched again when needed. */
const CACHE_LIMIT = 6000;
/** Rows fetched beyond the visible ones, in each direction. */
const OVERSCAN = 60;

/**
 * Fetches the rows around the visible window page by page and caches them; a new `cacheKey` (e.g. a new layout)
 * starts an empty cache. `fetchPage` must be stable (useCallback) and may reject with ignorable errors.
 */
export function usePages<T>(
  cacheKey: unknown,
  total: number,
  first: number,
  visibleRows: number,
  fetchPage: ((from: number, count: number) => Promise<Page<T>>) | null,
  onError: (reason: unknown) => void,
): Map<number, T> {
  const cache = useMemo(() => {
    void cacheKey;
    return new Map<number, T>();
  }, [cacheKey]);
  const [, setVersion] = useState(0);
  const onErrorRef = useRef(onError);
  useEffect(() => {
    onErrorRef.current = onError;
  });

  useEffect(() => {
    if (!fetchPage || total === 0) {
      return;
    }
    const from = Math.max(0, first - OVERSCAN);
    const to = Math.min(total, first + visibleRows + OVERSCAN);
    let missing = false;
    for (let row = Math.max(0, first - 1); row < Math.min(total, first + visibleRows + 1); row++) {
      if (!cache.has(row)) {
        missing = true;
        break;
      }
    }
    if (!missing) {
      return;
    }
    fetchPage(from, to - from)
      .then((page) => {
        page.items.forEach((item, i) => cache.set(page.from + i, item));
        if (cache.size > CACHE_LIMIT) {
          for (const row of cache.keys()) {
            if (row < from - CACHE_LIMIT / 3 || row > to + CACHE_LIMIT / 3) {
              cache.delete(row);
            }
          }
        }
        setVersion((version) => version + 1);
      })
      .catch((reason: unknown) => onErrorRef.current(reason));
  }, [cache, fetchPage, total, first, visibleRows]);

  return cache;
}
