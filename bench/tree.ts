/**
 * Structural comparison benchmark: parse two JSON or XML files of records, diff them (arrays by position, and
 * matched by key with moves), build the tree view, analyze the patterns (and suggest array keys), export a JSON Patch
 * (JSON) or CSV (XML). B has every price +5 %, some records removed, added and (for key matching) moved. Node, not a
 * browser: a lower bound for time, a rough guide for memory.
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
import { readXmlTrees } from '../src/core/formats/xml/parse.ts';
import { immediateContext } from '../src/core/model/task.ts';
import type { JsonNode } from '../src/core/model/tree.ts';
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

type Format = 'json' | 'xml';

const xmlRecord = (record: Record) =>
  `<record id="${record.id}" kind="${record.kind}" active="${record.active}">` +
  `<name>${record.name}</name><price>${record.price}</price>${record.tags.map((tag) => `<tag>${tag}</tag>`).join('')}` +
  '</record>';

function serialize(records: Record[], format: Format): Blob {
  return new Blob([
    format === 'json'
      ? JSON.stringify({ records })
      : `<?xml version="1.0"?>\n<records>\n${records.map(xmlRecord).join('\n')}\n</records>\n`,
  ]);
}

/** About `size` bytes of records as A, and B: prices +5 %, 1 % removed, 1 % added, 1 % moved (if `moves`). */
function generate(size: number, moves: boolean, format: Format): { a: Blob; b: Blob; records: number } {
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
    bytes += (format === 'json' ? JSON.stringify(record) : xmlRecord(record)).length + 1;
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
  return { a: serialize(records, format), b: serialize(changed, format), records: records.length };
}

function retainedMiB(): number {
  globalThis.gc?.();
  globalThis.gc?.();
  return process.memoryUsage().heapUsed / MiB;
}

const VARIANTS: Array<{ label: string; format: Format; moves: boolean; options: TreeDiffOptions }> = [
  { label: 'position', format: 'json', moves: false, options: DEFAULT_TREE_DIFF_OPTIONS },
  {
    label: 'by id',
    format: 'json',
    moves: true,
    options: { ...DEFAULT_TREE_DIFF_OPTIONS, arrays: [{ path: '/records', mode: 'key', key: 'id' }] },
  },
  { label: 'xml pos.', format: 'xml', moves: false, options: DEFAULT_TREE_DIFF_OPTIONS },
  {
    label: 'xml @id',
    format: 'xml',
    moves: true,
    options: { ...DEFAULT_TREE_DIFF_OPTIONS, arrays: [{ path: '/records/record', mode: 'key', key: '@id' }] },
  },
];

async function parse(format: Format, a: Blob, b: Blob): Promise<[JsonNode | null, JsonNode | null]> {
  const ctx = immediateContext();
  if (format === 'json') {
    const docA = await readJsonTree(a, ctx, 'parse A');
    const docB = await readJsonTree(b, ctx, 'parse B');
    return [docA?.root ?? null, docB?.root ?? null];
  }
  const fail = () => (error: unknown) => {
    throw error;
  };
  const docs = await readXmlTrees(a, b, 'keep', ctx, fail);
  return [docs?.a.root ?? null, docs?.b.root ?? null];
}

/** One run in a function of its own: its locals are freed when it returns. */
async function measure(variant: (typeof VARIANTS)[number], size: number) {
  const { a, b, records } = generate(size, variant.moves, variant.format);
  const ctx = immediateContext();
  const before = retainedMiB();
  const times: number[] = [];
  let start = performance.now();
  const lap = () => {
    const now = performance.now();
    times.push((now - start) / 1000);
    start = now;
  };
  const [rootA, rootB] = await parse(variant.format, a, b);
  lap();
  const diff = await diffTrees(rootA, rootB, variant.options, ctx);
  lap();
  const style = variant.format === 'json' ? 'json' : 'xml';
  const view = new TreeView(diff, rootA, rootB, style);
  view.layout(new Set()).rows(0, 100);
  lap();
  const patterns = analyzePatterns(diff, rootA, rootB, style);
  const suggestions = suggestArrayKeys(diff, rootA, rootB, style);
  lap();
  exportTree(
    { diff, rootA, rootB, style, options: variant.options, names: { a: 'a', b: 'b' } },
    variant.format === 'json' ? 'patch' : 'csv',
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
  'variant    size     records   changes  groups     parse      diff      view  patterns    export    heap  suggested',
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
