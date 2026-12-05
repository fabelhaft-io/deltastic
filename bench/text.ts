/**
 * Text diff benchmark: time and memory of reading, comparing and laying out generated files of growing size.
 * The basis for LIMITS in src/core/limits.ts (CLAUDE.md, "File size limits"). Node, not a browser: the numbers are
 * a lower bound for time and a rough guide for memory - check the browser before changing a limit.
 *
 *   npm run bench                 all sizes and scenarios
 *   npm run bench -- 10 50        only these sizes (MiB)
 *   npm run bench -- --index 200  index mode (lines read back from the files), with the peak memory
 */
import {
  DEFAULT_TEXT_DIFF_OPTIONS,
  compareIndexedFiles,
  compareTextFiles,
  type TextComparison,
} from '../src/core/diff/text/compare.ts';
import { TextSearch } from '../src/core/diff/text/search.ts';
import { TextLayout } from '../src/core/diff/text/layout.ts';
import { readText } from '../src/core/formats/text/read.ts';
import type { TextFile } from '../src/core/formats/text/read.ts';
import { immediateContext, type TaskContext } from '../src/core/model/task.ts';

const MiB = 1024 * 1024;
const DEFAULT_SIZES = [1, 10, 25, 50, 100, 150];
const INDEX = process.argv.includes('--index');

interface Scenario {
  name: string;
  /** B's line i, given A's line i; null = drop the line */
  change: (line: string, i: number, random: () => number) => string | null;
}

const SCENARIOS: Scenario[] = [
  {
    name: 'sparse (0.1 % changed)',
    change: (line, _i, random) => (random() < 0.001 ? mutate(line, random) : line),
  },
  {
    name: 'dense (20 % changed)',
    change: (line, _i, random) => (random() < 0.2 ? mutate(line, random) : line),
  },
  {
    // worst case for the diff: nothing in common, every line unique - the work budget has to stop it
    name: 'all different',
    change: (_line, i) => `other ${i} ${'y'.repeat(50)}`,
  },
];

function mutate(line: string, random: () => number): string | null {
  const roll = random();
  return roll < 0.3 ? null : roll < 0.5 ? `${line}\ninserted ${roll}` : `${line.slice(0, 20)}#${roll}`;
}

/** Deterministic, so runs are comparable. */
function mulberry32(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function generate(sizeMiB: number, scenario: Scenario): { a: Blob; b: Blob } {
  const random = mulberry32(42);
  const partsA: string[] = [];
  const partsB: string[] = [];
  let bytes = 0;
  for (let i = 0; bytes < sizeMiB * MiB; i++) {
    const line = `${i}\tproduct ${(i * 7919) % 100_000}\t${(i % 997) * 3.5}\tsome description text ${i % 13}`;
    partsA.push(line, '\n');
    const changed = scenario.change(line, i, random);
    if (changed !== null) {
      partsB.push(changed, '\n');
    }
    bytes += line.length + 1;
  }
  // one part per Blob: Node slices a Blob of a million parts slowly, a browser File is a single part anyway
  return { a: new Blob([partsA.join('')]), b: new Blob([partsB.join('')]) };
}

async function time<T>(run: () => Promise<T> | T): Promise<[T, number]> {
  const start = performance.now();
  const result = await run();
  return [result, performance.now() - start];
}

interface Run {
  report: string[];
  /** what the worker keeps for the view; its memory = heap with it - heap without it */
  kept: { fileA: TextFile | null; fileB: TextFile | null; comparison: TextComparison; layout: TextLayout } | null;
}

/** Samples live heap + array buffers at checkpoints (after a GC, every 200 ms): the peak of a run, roughly. */
function samplingContext(): { ctx: TaskContext; peak: () => number; reset: () => void } {
  let peak = 0;
  let last = 0;
  const sample = () => {
    // live memory, not garbage waiting for the collector
    globalThis.gc?.();
    const usage = process.memoryUsage();
    peak = Math.max(peak, (usage.heapUsed + usage.arrayBuffers) / MiB);
  };
  const base = immediateContext();
  return {
    ctx: {
      signal: base.signal,
      checkpoint: () => {
        // a full GC per sample: at most every 200 ms, so the time stays comparable
        if (performance.now() - last > 200) {
          sample();
          last = performance.now();
        }
        return Promise.resolve();
      },
      progress: () => {},
    },
    peak: () => {
      sample();
      return peak;
    },
    reset: () => {
      peak = 0;
    },
  };
}

/** Index mode: the generated files, held outside what is measured as kept (in a browser they are files on disk). */
let files: { a: Blob; b: Blob } | null = null;

async function bench(sizeMiB: number, scenario: Scenario) {
  const result = INDEX ? await runIndexed(sizeMiB, scenario) : await run(sizeMiB, scenario);
  const withKept = memoryMiB();
  result.kept = null;
  const withoutKept = memoryMiB();
  if (files !== null) {
    files = null;
  }
  console.log([...result.report, `kept ${Math.round(withKept - withoutKept)} MiB`].join(' | '));
}

async function run(sizeMiB: number, scenario: Scenario): Promise<Run> {
  const ctx = immediateContext();
  const { a, b } = generate(sizeMiB, scenario);
  const [[readA, readB], readMs] = await time(() => Promise.all([readText(a, ctx, 'A'), readText(b, ctx, 'B')]));
  if (readA.kind !== 'text' || readB.kind !== 'text') {
    throw new Error('generated files must be text');
  }
  const fileA = readA.file;
  const fileB = readB.file;
  const [comparison, diffMs] = await time(() => compareTextFiles(fileA, fileB, DEFAULT_TEXT_DIFF_OPTIONS, ctx));
  const [layout, layoutMs] = await time(
    () => new TextLayout(comparison, { mode: 'split', context: 3, expanded: new Set() }),
  );
  const [, viewMs] = await time(() => {
    layout.ruler(1000);
    for (let from = 0; from < layout.totalRows; from += Math.max(1, Math.floor(layout.totalRows / 20))) {
      layout.rows(from, 60);
    }
  });
  const { stats, exact } = comparison.summary;
  return {
    report: [
      `${String(sizeMiB).padStart(4)} MiB`,
      scenario.name.padEnd(24),
      `${fileA.lines.length.toLocaleString('en').padStart(10)} lines`,
      `read ${ms(readMs)}`,
      `diff ${ms(diffMs)}`,
      `layout ${ms(layoutMs)}`,
      `20 pages ${ms(viewMs)}`,
      `${stats.changes.toLocaleString('en')} changes${exact ? '' : ' (budget hit)'}`,
    ],
    kept: { fileA, fileB, comparison, layout },
  };
}

async function runIndexed(sizeMiB: number, scenario: Scenario): Promise<Run> {
  const { a, b } = generate(sizeMiB, scenario);
  files = { a, b };
  const sampling = samplingContext();
  const before = memoryMiB();
  sampling.reset();
  const [comparison, diffMs] = await time(() => compareIndexedFiles(a, b, DEFAULT_TEXT_DIFF_OPTIONS, sampling.ctx));
  if (!comparison) {
    throw new Error('generated files must be text');
  }
  const peak = sampling.peak() - before;
  const layout = new TextLayout(comparison, { mode: 'split', context: 3, expanded: new Set() });
  const [, viewMs] = await time(async () => {
    layout.ruler(1000);
    for (let from = 0; from < layout.totalRows; from += Math.max(1, Math.floor(layout.totalRows / 20))) {
      await layout.rows(from, 60);
    }
  });
  const [search, searchMs] = await time(() => TextSearch.run(comparison, 'description text 7', false, sampling.ctx));
  const { stats, exact } = comparison.summary;
  return {
    report: [
      `${String(sizeMiB).padStart(4)} MiB`,
      scenario.name.padEnd(24),
      `${comparison.a.lines.length.toLocaleString('en').padStart(10)} lines`,
      `read + diff ${ms(diffMs)}`,
      `20 pages ${ms(viewMs)}`,
      `search ${ms(searchMs)} (${search.total.toLocaleString('en')} hits)`,
      `${stats.changes.toLocaleString('en')} changes${exact ? '' : ' (budget hit)'}`,
      `peak ~${Math.round(peak)} MiB`,
    ],
    kept: { fileA: null, fileB: null, comparison, layout },
  };
}

/** Heap plus array buffers (Int32Array ids, eols), after a full GC. */
function memoryMiB(): number {
  globalThis.gc?.();
  const usage = process.memoryUsage();
  return (usage.heapUsed + usage.arrayBuffers) / MiB;
}

function ms(value: number): string {
  return `${Math.round(value).toLocaleString('en').padStart(6)} ms`;
}

const sizes = process.argv
  .slice(2)
  .filter((arg) => arg !== '--index')
  .map(Number)
  .filter((size) => size > 0);
if (!globalThis.gc) {
  console.warn('run with --expose-gc (npm run bench does) for meaningful heap numbers');
}
for (const size of sizes.length > 0 ? sizes : DEFAULT_SIZES) {
  for (const scenario of SCENARIOS) {
    await bench(size, scenario);
  }
}
