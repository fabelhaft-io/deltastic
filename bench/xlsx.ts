/**
 * Excel benchmark: two synthetic workbooks (the records of bench:table: id, kind, name, price, active, a date), B
 * with every price +5 %, 1 % of the rows removed and 1 % added, re-sorted; read both and compare them with rows
 * matched by `id`. Reports the file size, what the parts unpack to (both sides), the time and the heap the
 * comparison keeps - the basis of `LIMITS.xlsx`. Node, not a browser: a lower bound for time, a rough guide for
 * memory.
 *
 *   npm run bench:xlsx               100k and 500k rows
 *   npm run bench:xlsx -- 50 1000    these numbers of rows (thousands)
 */
import { DEFAULT_TABLE_DIFF_OPTIONS } from '../src/core/diff/table/diff.ts';
import { compareWorkbookFiles } from '../src/core/diff/table/workbook.ts';
import { writeWorkbook, type CellInput } from '../src/core/formats/xlsx/write.ts';
import { immediateContext } from '../src/core/model/task.ts';

const MiB = 1024 * 1024;
const HEADER: CellInput[] = ['id', 'kind', 'name', 'price', 'active', 'since'];

async function generate(count: number): Promise<{ a: Blob; b: Blob }> {
  const rows: CellInput[][] = [];
  const changed: CellInput[][] = [];
  for (let i = 0; i < count; i++) {
    const row = (price: number): CellInput[] => [
      `R${i}`,
      `k${i % 7}`,
      `record number ${i}`,
      price,
      i % 2 === 0,
      { date: 40000 + (i % 3000) },
    ];
    rows.push(row(Math.round(i * 125) / 100));
    if (i % 100 !== 50) {
      changed.push(row(Math.round(i * 125 * 1.05) / 100));
    }
    if (i % 100 === 70) {
      changed.push([`N${i}`, 'k0', `new record ${i}`, 1, true, { date: 45000 }]);
    }
  }
  changed.sort((x, y) => String(x[1]).localeCompare(String(y[1])) || String(x[2]).localeCompare(String(y[2])));
  const a = await writeWorkbook([{ name: 'Records', rows: [HEADER, ...rows] }]);
  const b = await writeWorkbook([{ name: 'Records', rows: [HEADER, ...changed] }]);
  return { a, b };
}

function retainedMiB(): number {
  globalThis.gc?.();
  globalThis.gc?.();
  return process.memoryUsage().heapUsed / MiB;
}

async function measure(count: number) {
  const { a, b } = await generate(count);
  const before = retainedMiB();
  const budget = { remaining: Number.MAX_SAFE_INTEGER };
  const start = performance.now();
  const comparison = await compareWorkbookFiles(
    a,
    b,
    { header: 'auto', options: { ...DEFAULT_TABLE_DIFF_OPTIONS, keyColumns: ['id'] }, formulas: false },
    budget,
    immediateContext(),
  );
  const seconds = (performance.now() - start) / 1000;
  const heap = retainedMiB() - before;
  const unpacked = (Number.MAX_SAFE_INTEGER - budget.remaining) / MiB;
  return { file: a.size / MiB, unpacked, seconds, heap, changes: comparison.sheets[0]?.summary.changes ?? 0 };
}

const counts = process.argv
  .slice(2)
  .map(Number)
  .filter((n) => n > 0);
console.log('rows       file A   unpacked (A+B)   read+diff      heap   heap/unpacked   changes');
for (const thousands of counts.length > 0 ? counts : [100, 500]) {
  const result = await measure(thousands * 1000);
  console.log(
    [
      `${thousands}k`.padEnd(8),
      `${result.file.toFixed(1)} MiB`.padStart(9),
      `${result.unpacked.toFixed(0)} MiB`.padStart(16),
      `${result.seconds.toFixed(2)} s`.padStart(11),
      `${result.heap.toFixed(0)} MiB`.padStart(9),
      (result.heap / result.unpacked).toFixed(2).padStart(15),
      String(result.changes).padStart(9),
    ].join(' '),
  );
}
