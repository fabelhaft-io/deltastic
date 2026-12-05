import { describe, expect, it } from 'vitest';
import { bucketRows, heatmapColumnWidth } from './heatmapLayout.ts';

describe('heatmap layout', () => {
  it('shares at most 720 px, and no more than the available width', () => {
    expect(heatmapColumnWidth(4, 0)).toBe(32);
    expect(heatmapColumnWidth(40, 0)).toBe(18);
    expect(heatmapColumnWidth(40, 2000)).toBe(18);
    // a phone: 23 columns in 330 px instead of 23 * 31 px
    expect(heatmapColumnWidth(23, 330)).toBe(14);
    // never narrower than 2 px: the frame scrolls then
    expect(heatmapColumnWidth(500, 330)).toBe(2);
  });

  it('clamps the row range of the last bucket to the real rows', () => {
    // 1,000 rows in 77 buckets of 13: the last one holds rows 989-1,000, not 989-1,001
    expect(bucketRows(76, 13, 77, 1000)).toEqual({ first: 989, last: 1000 });
    expect(bucketRows(0, 13, 77, 1000)).toEqual({ first: 1, last: 13 });
    expect(bucketRows(2, 1, 3, 3)).toEqual({ first: 3, last: 3 });
    // unknown row count: the buckets' size
    expect(bucketRows(76, 13, 77, 0)).toEqual({ first: 989, last: 1001 });
  });
});
