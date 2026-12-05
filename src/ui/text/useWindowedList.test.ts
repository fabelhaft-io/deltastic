import { describe, expect, it } from 'vitest';
import { scrollTopForRow, type WindowMetrics } from './useWindowedList.ts';

/** What `useWindowedList` shows at a scrollTop (the same formula). */
function firstFloatAt(scrollTop: number, metrics: Omit<WindowMetrics, 'firstFloat'>): number {
  const { scaled, maxScrollTop, maxFirst, rowHeight } = metrics;
  return scaled ? (maxScrollTop > 0 ? (scrollTop / maxScrollTop) * maxFirst : 0) : scrollTop / rowHeight;
}

describe('scrollTopForRow', () => {
  const plain = { fullRows: 10, maxFirst: 90, scaled: false, maxScrollTop: 1800, rowHeight: 20 };

  it('leaves a fully visible row alone and scrolls only as far as needed', () => {
    expect(scrollTopForRow(5, 'nearest', { ...plain, firstFloat: 0 })).toBeNull();
    expect(scrollTopForRow(10, 'nearest', { ...plain, firstFloat: 0 })).toBe(20);
    expect(scrollTopForRow(3, 'nearest', { ...plain, firstFloat: 5 })).toBe(60);
    // a row half scrolled out at the top is brought in
    expect(scrollTopForRow(5, 'nearest', { ...plain, firstFloat: 5.5 })).toBe(100);
    expect(scrollTopForRow(40, 'third', { ...plain, firstFloat: 0 })).toBe(740);
  });

  it('keeps the row inside the viewport of a scaled list', () => {
    // 1 M rows of 20 px, the scrollbar capped at 8 M px: one pixel of scrollTop is 1/8 row
    const total = 1_000_000;
    const viewportHeight = 397;
    const rowHeight = 20;
    const fullRows = Math.floor(viewportHeight / rowHeight);
    const metrics = {
      fullRows,
      maxFirst: total - fullRows,
      scaled: true,
      maxScrollTop: 8_000_000 - viewportHeight,
      rowHeight,
    };
    for (const start of [0, 123_457, 765_431]) {
      // moving the cursor down row by row: every row ends up fully visible
      let scrollTop = Math.round((start / metrics.maxFirst) * metrics.maxScrollTop);
      const firstRow = Math.ceil(firstFloatAt(scrollTop, metrics));
      for (let row = firstRow; row < firstRow + 3 * fullRows; row++) {
        scrollTop =
          scrollTopForRow(row, 'nearest', { ...metrics, firstFloat: firstFloatAt(scrollTop, metrics) }) ?? scrollTop;
        expect(Number.isInteger(scrollTop)).toBe(true);
        const firstFloat = firstFloatAt(scrollTop, metrics);
        expect(row).toBeGreaterThanOrEqual(firstFloat - 1e-6);
        expect((row + 1 - firstFloat) * rowHeight).toBeLessThanOrEqual(viewportHeight + 1e-6);
      }
      // and back up
      for (let row = firstRow + 3 * fullRows - 1; row >= firstRow; row--) {
        scrollTop =
          scrollTopForRow(row, 'nearest', { ...metrics, firstFloat: firstFloatAt(scrollTop, metrics) }) ?? scrollTop;
        const firstFloat = firstFloatAt(scrollTop, metrics);
        expect(row).toBeGreaterThanOrEqual(firstFloat - 1e-6);
        expect((row + 1 - firstFloat) * rowHeight).toBeLessThanOrEqual(viewportHeight + 1e-6);
      }
    }
  });
});
