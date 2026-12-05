/** The widest a column of the heatmap gets, and the width all columns share at most (as on a desktop). */
export const MAX_COLUMN_WIDTH = 32;
const MAX_CELLS_WIDTH = 720;
const MIN_COLUMN_WIDTH = 2;

/**
 * The width of one column: the columns share at most 720 px, and no more than `available` (the width of the frame,
 * minus the strips) - on a phone they get narrower instead of widening the page. Below 2 px the frame scrolls.
 */
export function heatmapColumnWidth(columns: number, available: number): number {
  const budget = available > 0 ? Math.min(MAX_CELLS_WIDTH, available) : MAX_CELLS_WIDTH;
  return Math.max(MIN_COLUMN_WIDTH, Math.min(MAX_COLUMN_WIDTH, Math.floor(budget / Math.max(1, columns))));
}

/**
 * The merged rows (1-based, inclusive) a bucket covers. The last bucket covers fewer than `rowsPerBucket` rows:
 * `rows` (the real number of merged rows) clamps it; 0 if unknown.
 */
export function bucketRows(
  bucket: number,
  rowsPerBucket: number,
  buckets: number,
  rows: number,
): { first: number; last: number } {
  const total = rows > 0 ? Math.min(rows, buckets * rowsPerBucket) : buckets * rowsPerBucket;
  const first = Math.min(total, bucket * rowsPerBucket + 1);
  return { first, last: Math.min(total, first + rowsPerBucket - 1) };
}
