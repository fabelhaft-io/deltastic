/**
 * Table comparison benchmark: parse two CSV files of records, diff them (rows by position, and matched by a key
 * column with the rows re-sorted), build the view and a page of rows, analyze the patterns, the heatmap and the key
 * suggestion, export the changes as CSV. B has every price +5 %, 1 % of the rows removed and 1 % added. Node, not a
 * browser: a lower bound for time, a rough guide for memory.
 *
 *   npm run bench:table              10 and 50 MiB
 *   npm run bench:table -- 25 100    these sizes (MiB)
 */
import { analyzeTablePatterns, tableHeatmap } from '../src/core/analyze/table.ts';
import { compareTableFiles } from '../src/core/diff/table/compare.ts';
import { DEFAULT_TABLE_DIFF_OPTIONS, type TableDiffOptions } from '../src/core/diff/table/diff.ts';
import { exportTable } from '../src/core/diff/table/export.ts';
import { TableView } from '../src/core/diff/table/view.ts';
import { immediateContext } from '../src/core/model/task.ts';

const MiB = 1024 * 1024;
const HEADER = 'id,kind,name,price,active,note';

/** About `size` bytes of rows as A, and B: prices +5 %, 1 % removed, 1 % added, re-sorted (if `sorted`). */
function generate(size: number, shuffle: boolean): { a: Blob; b: Blob; rows: number } {
  const rows: string[][] = [];
  let bytes = HEADER.length + 1;
  for (let i = 0; bytes < size; i++) {
    const row = [
      `R${i}`,
      `k${i % 7}`,
      `record number ${i}`,
      (i * 1.25).toFixed(2),
      String(i % 2 === 0),
      `note ${i % 13}`,
    ];
    rows.push(row);
    bytes += row.join(',').length + 1;
  }
  let changed: string[][] = [];
  rows.forEach((row, i) => {
    if (i % 100 === 50) {
      return;
    }
    changed.push([row[0], row[1], row[2], (Number(row[3]) * 1.05).toFixed(2), row[4], row[5]] as string[]);
    if (i % 100 === 70) {
      changed.push([`N${i}`, 'k0', `new record ${i}`, '1.00', 'true', 'new']);
    }
  });
  if (shuffle) {
    // sorted by kind, then name: a different order than A's
    changed = changed.sort(
      (x, y) => (x[1] as string).localeCompare(y[1] as string) || (x[2] as string).localeCompare(y[2] as string),
    );
  }
  const csv = (list: string[][]) => new Blob([`${HEADER}\n${list.map((row) => row.join(',')).join('\n')}\n`]);
  return { a: csv(rows), b: csv(changed), rows: rows.length };
}

function retainedMiB(): number {
  globalThis.gc?.();
  globalThis.gc?.();
  return process.memoryUsage().heapUsed / MiB;
}

const VARIANTS: Array<{ label: string; shuffle: boolean; options: TableDiffOptions }> = [
  { label: 'position', shuffle: false, options: DEFAULT_TABLE_DIFF_OPTIONS },
  { label: 'by key', shuffle: true, options: { ...DEFAULT_TABLE_DIFF_OPTIONS, keyColumns: ['id'] } },
];

/** One run in a function of its own: its locals are freed when it returns. */
async function measure(variant: (typeof VARIANTS)[number], size: number) {
  const { a, b, rows } = generate(size, variant.shuffle);
  const ctx = immediateContext();
  const before = retainedMiB();
  const times: number[] = [];
  let start = performance.now();
  const lap = () => {
    const now = performance.now();
    times.push((now - start) / 1000);
    start = now;
  };
  const comparison = await compareTableFiles(
    a,
    b,
    { a: ',', b: ',' },
    { header: 'auto', options: variant.options, formulas: false },
    ctx,
  );
  if (!comparison) {
    throw new Error('binary?');
  }
  lap();
  const view = new TableView(comparison.diff, comparison.a, comparison.b);
  const layout = view.layout(true, new Set());
  layout.rows(0, 100, [0, 1, 2, 3, 4, 5]);
  layout.ruler(1000);
  view.changes(0, 100, 'changed', null);
  lap();
  const patterns = analyzeTablePatterns(view);
  tableHeatmap(view, 80);
  lap();
  exportTable(view, 'csv', { a: 'a', b: 'b' }, variant.options);
  lap();
  const heap = retainedMiB() - before;
  return {
    rows,
    changes: comparison.summary.changes,
    groups: patterns.groups.length,
    suggested: comparison.summary.suggestion?.column ?? '-',
    times,
    heap,
  };
}

const sizes = process.argv
  .slice(2)
  .map(Number)
  .filter((n) => n > 0);
const cell = (text: string, width: number) => text.padStart(width);
console.log(
  'variant    size        rows   changes  groups  read+diff      view  patterns    export    heap  suggested',
);
for (const sizeMiB of sizes.length > 0 ? sizes : [10, 50]) {
  for (const variant of VARIANTS) {
    const result = await measure(variant, sizeMiB * MiB);
    console.log(
      [
        variant.label.padEnd(8),
        cell(`${sizeMiB} MiB`, 7),
        cell(String(result.rows), 11),
        cell(String(result.changes), 9),
        cell(String(result.groups), 7),
        ...result.times.map((seconds) => cell(`${seconds.toFixed(2)} s`, 9)),
        cell(`${result.heap.toFixed(0)} MiB`, 8),
        ` ${result.suggested}`,
      ].join(' '),
    );
  }
}
