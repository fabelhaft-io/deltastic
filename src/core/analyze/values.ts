import type { TreeChangeKind } from '../diff/tree/diff.ts';
import { preview, type JsonNode } from '../model/tree.ts';
import { numberLiteral, type ValuePair } from './patterns.ts';

/**
 * Value views of one pattern group (CLAUDE.md, "Visualizations"): what the changed values look like as a whole.
 * Numbers: a histogram of the differences (absolute and relative) and an old-vs-new scatter; categories: the flows
 * from old to new values (a Sankey); added / removed values: their distribution. Aggregates only - bins, the top
 * flows, a sample of points - never all values.
 */

export interface Histogram {
  /** the range the bins cover: bin `i` is `[min + i * width, min + (i + 1) * width)`, the last one closed */
  min: number;
  max: number;
  counts: number[];
}

export type ValueSummary =
  /** changed numbers (at least 80 % of the pairs) */
  | {
      type: 'numbers';
      count: number;
      /** pairs with a number on both sides */
      numeric: number;
      /** `new - old` */
      difference: Histogram;
      /** `new / old - 1` as a percentage, for the pairs with an old value other than 0; null if fewer than 2 */
      percent: Histogram | null;
      /** old / new pairs, `[a0, b0, a1, b1, ...]`; every pair if `sampled` is false */
      points: number[];
      sampled: boolean;
    }
  /** changed values of any other kind: how they flow from old to new */
  | {
      type: 'flows';
      count: number;
      /** largest first */
      flows: Array<{ a: string; b: string; count: number }>;
      /** changes in flows beyond `flows` */
      other: number;
    }
  /** added or removed values: numbers as a histogram, else the most frequent values */
  | { type: 'distribution'; count: number; histogram: Histogram }
  | { type: 'frequent'; count: number; values: Array<{ value: string; count: number }>; other: number }
  /** nothing to show (objects, whole rows, moves) */
  | { type: 'none'; count: number };

const BINS = 30;
const MAX_POINTS = 2000;
const MAX_FLOWS = 12;
const MAX_VALUES = 12;
const PREVIEW = 40;

/** A histogram of `values` in `BINS` equal bins (one bin if they are all equal). */
export function histogram(values: readonly number[], bins = BINS): Histogram {
  let min = Infinity;
  let max = -Infinity;
  for (const value of values) {
    min = Math.min(min, value);
    max = Math.max(max, value);
  }
  if (values.length === 0) {
    return { min: 0, max: 0, counts: [] };
  }
  const n = min === max ? 1 : bins;
  const counts = new Array<number>(n).fill(0);
  const width = (max - min) / n;
  for (const value of values) {
    const bin = width === 0 ? 0 : Math.min(n - 1, Math.floor((value - min) / width));
    counts[bin] = (counts[bin] as number) + 1;
  }
  return { min, max, counts };
}

const numberOf = (node: JsonNode | null): number | null => {
  const literal = node ? numberLiteral(node) : null;
  return literal === null ? null : Number(literal);
};

const label = (node: JsonNode | null) => (node === null ? '(none)' : preview(node, PREVIEW));

/** The value view of a group's changes. */
export function summarizeValues(kind: TreeChangeKind, pairs: readonly ValuePair[]): ValueSummary {
  const count = pairs.length;
  if (kind === 'added' || kind === 'removed') {
    const nodes = pairs.map((pair) => (kind === 'added' ? pair.b : pair.a));
    if (nodes.some((node) => node !== null && node.type !== 'scalar')) {
      return { type: 'none', count };
    }
    const numbers = nodes.map(numberOf).filter((value): value is number => value !== null);
    if (numbers.length >= 2 && numbers.length >= 0.8 * count) {
      return { type: 'distribution', count, histogram: histogram(numbers) };
    }
    const values = new Map<string, number>();
    for (const node of nodes) {
      const key = label(node);
      values.set(key, (values.get(key) ?? 0) + 1);
    }
    const sorted = [...values].map(([value, n]) => ({ value, count: n })).sort((x, y) => y.count - x.count);
    const top = sorted.slice(0, MAX_VALUES);
    return { type: 'frequent', count, values: top, other: count - top.reduce((sum, value) => sum + value.count, 0) };
  }
  if (kind !== 'changed') {
    return { type: 'none', count };
  }

  const olds: number[] = [];
  const news: number[] = [];
  for (const { a, b } of pairs) {
    const x = numberOf(a);
    const y = numberOf(b);
    if (x !== null && y !== null) {
      olds.push(x);
      news.push(y);
    }
  }
  if (olds.length >= 2 && olds.length >= 0.8 * count) {
    const differences = olds.map((x, i) => (news[i] as number) - x);
    const percents: number[] = [];
    olds.forEach((x, i) => {
      if (x !== 0) {
        percents.push(((news[i] as number) / x - 1) * 100);
      }
    });
    const step = Math.max(1, Math.ceil(olds.length / MAX_POINTS));
    const points: number[] = [];
    for (let i = 0; i < olds.length; i += step) {
      points.push(olds[i] as number, news[i] as number);
    }
    return {
      type: 'numbers',
      count,
      numeric: olds.length,
      difference: histogram(differences),
      percent: percents.length >= 2 ? histogram(percents) : null,
      points,
      sampled: step > 1,
    };
  }

  if (pairs.every(({ a, b }) => (a === null || a.type === 'scalar') && (b === null || b.type === 'scalar'))) {
    const flows = new Map<string, { a: string; b: string; count: number }>();
    for (const { a, b } of pairs) {
      const x = label(a);
      const y = label(b);
      const key = `${x}\u0000${y}`;
      const flow = flows.get(key);
      if (flow) {
        flow.count++;
      } else {
        flows.set(key, { a: x, b: y, count: 1 });
      }
    }
    const sorted = [...flows.values()].sort((x, y) => y.count - x.count);
    const top = sorted.slice(0, MAX_FLOWS);
    return { type: 'flows', count, flows: top, other: count - top.reduce((sum, flow) => sum + flow.count, 0) };
  }
  return { type: 'none', count };
}
