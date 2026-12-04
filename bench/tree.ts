/**
 * Structural comparison benchmark: parse two JSON files of records, diff them (arrays by position, and matched by
 * key with moves), build the tree view, analyze the patterns (and suggest array keys), export a JSON Patch. B has every price +5 %, some
 * records removed, added and (for key matching) moved. Node, not a browser: a lower bound for time, a rough guide
 * for memory.
 *
 *   npm run bench:tree              10 and 50 MiB
 *   npm run bench:tree -- 25 100    these sizes (MiB)
 */
import { suggestArrayKeys } from '../src/core/analyze/keys.ts';
import { analyzePatterns } from '../src/core/analyze/patterns.ts';
import { diffTrees } from '../src/core/diff/tree/diff.ts';
import { exportTree } from '../src/core/diff/tree/export.ts';
import { TreeView } from '../src/core/diff/tree/view.ts';
import { readJsonTree } from '../src/core/formats/json/parse.ts';
import { immediateContext } from '../src/core/model/task.ts';
import { DEFAULT_TREE_DIFF_OPTIONS, type TreeDiffOptions } from '../src/core/normalize/tree.ts';

const MiB = 1024 * 1024;

interface Record {
  id: number;
  kind: string;
  name: string;
  price: number;
  tags: string[];
  active: boolean;
}

/** About `size` bytes of records as A, and B: prices +5 %, 1 % removed, 1 % added, 1 % moved (if `moves`). */
function generate(size: number, moves: boolean): { a: Blob; b: Blob; records: number } {
  const records: Record[] = [];
  let bytes = 0;
  for (let i = 0; bytes < size; i++) {
    const record = {
      id: i,
      kind: `k${i % 7}`,
      name: `record number ${i}`,
      price: Math.round(i * 1.25 * 100) / 100,
      tags: ['a', 'b'],
      active: i % 2 === 0,
    };
    records.push(record);
    bytes += JSON.stringify(record).length + 1;
  }
  const changed: Record[] = [];
  records.forEach((record, i) => {
    if (i % 100 === 50) {
      return;
    }
    changed.push({ ...record, price: Math.round(record.price * 105) / 100 });
    if (i % 100 === 70) {
      changed.push({ ...record, id: records.length + i, name: `new record ${i}` });
    }
  });
  if (moves) {
    // every 100th record goes 10 places down
    for (let i = 0; i + 10 < changed.length; i += 100) {
      const [record] = changed.splice(i, 1);
      changed.splice(i + 10, 0, record as Record);
    }
  }
  return {
    a: new Blob([JSON.stringify({ records })]),
    b: new Blob([JSON.stringify({ records: changed })]),
    records: records.length,
  };
}

function retainedMiB(): number {
  globalThis.gc?.();
  globalThis.gc?.();
  return process.memoryUsage().heapUsed / MiB;
}

const VARIANTS: Array<{ label: string; moves: boolean; options: TreeDiffOptions }> = [
  { label: 'position', moves: false, options: DEFAULT_TREE_DIFF_OPTIONS },
  {
    label: 'by id',
    moves: true,
    options: { ...DEFAULT_TREE_DIFF_OPTIONS, arrays: [{ path: '/records', mode: 'key', key: 'id' }] },
  },
];

/** One run in a function of its own: its locals are freed when it returns. */
async function measure(variant: (typeof VARIANTS)[number], size: number) {
  const { a, b, records } = generate(size, variant.moves);
  const ctx = immediateContext();
  const before = retainedMiB();
  const times: number[] = [];
  let start = performance.now();
  const lap = () => {
    const now = performance.now();
    times.push((now - start) / 1000);
    start = now;
  };
  const docA = await readJsonTree(a, ctx, 'parse A');
  const docB = await readJsonTree(b, ctx, 'parse B');
  lap();
  const diff = await diffTrees(docA?.root ?? null, docB?.root ?? null, variant.options, ctx);
  lap();
  const view = new TreeView(diff, docA?.root ?? null, docB?.root ?? null);
  view.layout(new Set()).rows(0, 100);
  lap();
  const patterns = analyzePatterns(diff, docA?.root ?? null, docB?.root ?? null);
  const suggestions = suggestArrayKeys(diff, docA?.root ?? null, docB?.root ?? null);
  lap();
  exportTree(
    { diff, rootA: docA?.root ?? null, rootB: docB?.root ?? null, options: variant.options, names: { a: 'a', b: 'b' } },
    'patch',
  );
  lap();
  // measured while everything is still in use
  const heap = retainedMiB() - before;
  return {
    records,
    changes: diff.changes.length,
    groups: patterns.groups.length,
    suggested: suggestions.map((suggestion) => `${suggestion.display} by ${suggestion.key}`).join(', ') || '-',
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
  'variant    size     records   changes  groups     parse      diff      view  patterns     patch    heap  suggested',
);
for (const sizeMiB of sizes.length > 0 ? sizes : [10, 50]) {
  for (const variant of VARIANTS) {
    const result = await measure(variant, sizeMiB * MiB);
    console.log(
      [
        variant.label.padEnd(8),
        cell(`${sizeMiB} MiB`, 7),
        cell(String(result.records), 10),
        cell(String(result.changes), 9),
        cell(String(result.groups), 7),
        ...result.times.map((seconds) => cell(`${seconds.toFixed(2)} s`, 9)),
        cell(`${result.heap.toFixed(0)} MiB`, 8),
        ` ${result.suggested}`,
      ].join(' '),
    );
  }
}
