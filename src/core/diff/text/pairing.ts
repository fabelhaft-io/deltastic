import type { LineSource } from '../../formats/text/source.ts';
import type { TaskContext } from '../../model/task.ts';
import type { DiffBlock } from '../sequence.ts';

/**
 * Which lines of a replaced block are "modified" (paired with a line of the other side, shown in one row with a
 * word diff) and which are removed and added. The line diff only knows that a run of A lines became a run of B
 * lines; pairing them by position makes two unrelated files one block of "modified" lines. So:
 *
 * - a single line between equal lines stays paired, however much it changed (`9.99` -> `10.49`): it is the line
 *   at that place, edited
 * - small blocks are aligned by similarity (`similarity`, at least `SIMILAR`): the pairs keep their order, lines
 *   without a similar partner are removed or added - the block becomes a sequence of replace / delete / insert
 *   blocks
 * - large blocks (or once the work budget is used up) are judged as a whole from a sample of lines paired by
 *   position: mostly similar - kept as they are; else removed and added
 *
 * Works on a `LineSource`, so in index mode only the lines of changed blocks are read back.
 */

/** Two lines are similar from this Dice coefficient of their character pairs on. */
export const SIMILAR = 0.5;
/** Blocks up to this many line pairs (A lines x B lines) are aligned line by line. */
const MAX_CELLS = 2500;
/** Line pairs compared for alignments in all, before the remaining blocks are only sampled. */
const CELL_BUDGET = 5_000_000;
/** Line pairs sampled from a large block. */
const SAMPLES = 64;
/** Characters of a line that count: the first and last half of this (long lines differ in their ends, too). */
const PROFILE_CHARS = 1000;
/** Lines of blocks to align are read in runs: blocks at most this many lines apart are read together... */
const READ_GAP = 256;
/** ...as long as a run spans at most this many lines. */
const READ_SPAN = 8192;

/**
 * A line as `similarity` compares it: trimmed, in lower case, at most `PROFILE_CHARS`; its character pairs (sorted)
 * are computed when needed.
 */
export class Line {
  readonly text: string;
  private sorted: Uint32Array | null = null;

  constructor(line: string) {
    let text = line.trim().toLowerCase();
    if (text.length > PROFILE_CHARS) {
      text = text.slice(0, PROFILE_CHARS / 2) + text.slice(-PROFILE_CHARS / 2);
    }
    this.text = text;
  }

  get pairs(): Uint32Array {
    if (!this.sorted) {
      const { text } = this;
      const pairs = new Uint32Array(Math.max(0, text.length - 1));
      for (let i = 0; i < pairs.length; i++) {
        pairs[i] = text.charCodeAt(i) * 0x10000 + text.charCodeAt(i + 1);
      }
      this.sorted = pairs.sort();
    }
    return this.sorted;
  }
}

/**
 * How alike two lines are, 0 to 1: the Dice coefficient of their character pairs (as multisets), leading and
 * trailing whitespace and case ignored - so indentation alone doesn't make lines alike, and a change of case is an
 * edit. Lines of fewer than two characters are alike only if equal. Where bounds decide whether the lines reach
 * `SIMILAR`, a bound is returned instead of the exact value: lines that share most of their start and end (a value
 * changed in the middle) need no counting.
 */
export function similarity(a: Line, b: Line): number {
  const x = a.text;
  const y = b.text;
  if (x === y) {
    return 1;
  }
  const lengthX = x.length;
  const lengthY = y.length;
  if (lengthX < 2 || lengthY < 2) {
    return 0;
  }
  // character pairs: one less than characters
  const pairsX = lengthX - 1;
  const pairsY = lengthY - 1;
  const total = pairsX + pairsY;
  // at most all pairs of the shorter line are common
  const upper = (2 * Math.min(pairsX, pairsY)) / total;
  if (upper < SIMILAR) {
    return upper;
  }
  // a common start and end (not overlapping) share their pairs
  const shorter = Math.min(lengthX, lengthY);
  let start = 0;
  while (start < shorter && x.charCodeAt(start) === y.charCodeAt(start)) {
    start++;
  }
  let end = 0;
  while (end < shorter - start && x.charCodeAt(lengthX - 1 - end) === y.charCodeAt(lengthY - 1 - end)) {
    end++;
  }
  const lower = (2 * (Math.max(0, start - 1) + Math.max(0, end - 1))) / total;
  if (lower >= SIMILAR) {
    return lower;
  }
  return (2 * commonCount(a.pairs, b.pairs)) / total;
}

/** The size of the multiset intersection of two sorted arrays. */
function commonCount(x: Uint32Array, y: Uint32Array): number {
  let common = 0;
  let i = 0;
  let j = 0;
  while (i < x.length && j < y.length) {
    const p = x[i] as number;
    const q = y[j] as number;
    if (p === q) {
      common++;
      i++;
      j++;
    } else if (p < q) {
      i++;
    } else {
      j++;
    }
  }
  return common;
}

type Treatment = 'keep' | 'align' | 'judge';

/** The blocks with every replaced block split into what is modified, removed and added. */
export async function pairSimilarLines(
  blocks: DiffBlock[],
  a: LineSource,
  b: LineSource,
  ctx: TaskContext,
): Promise<DiffBlock[]> {
  // what happens to each block, decided first: the blocks to align are read in runs
  let budget = CELL_BUDGET;
  const treatments = blocks.map((block): Treatment => {
    const cells = (block.aEnd - block.aStart) * (block.bEnd - block.bStart);
    if (block.kind !== 'replace' || cells === 1) {
      return 'keep';
    }
    if (cells <= MAX_CELLS && cells <= budget) {
      budget -= cells;
      return 'align';
    }
    return 'judge';
  });
  const toAlign = blocks.filter((_, index) => treatments[index] === 'align');
  const readerA = new RunReader(
    a,
    toAlign.map((block) => [block.aStart, block.aEnd]),
  );
  const readerB = new RunReader(
    b,
    toAlign.map((block) => [block.bStart, block.bEnd]),
  );
  const result: DiffBlock[] = [];
  const total = blocks.length;
  ctx.progress('pair', 0, total);
  for (let index = 0; index < blocks.length; index++) {
    const block = blocks[index] as DiffBlock;
    const treatment = treatments[index] as Treatment;
    if (treatment === 'keep') {
      result.push(block);
    } else if (treatment === 'align') {
      const linesA = (await readerA.next()).map((line) => new Line(line));
      const linesB = (await readerB.next()).map((line) => new Line(line));
      for (const part of align(block, linesA, linesB)) {
        result.push(part);
      }
    } else {
      for (const part of await judge(block, a, b)) {
        result.push(part);
      }
    }
    if ((index & 0xff) === 0xff) {
      ctx.progress('pair', index, total);
      await ctx.checkpoint();
    }
  }
  ctx.progress('pair', total, total);
  return result;
}

/**
 * The lines of a list of ranges (in order), one range after the other; ranges close to each other are read with
 * one `lines` call - in index mode one read of the file instead of one per block.
 */
class RunReader {
  private readonly source: LineSource;
  private readonly ranges: Array<[number, number]>;
  private position = 0;
  private run: { from: number; to: number; lines: readonly string[] } | null = null;

  constructor(source: LineSource, ranges: Array<[number, number]>) {
    this.source = source;
    this.ranges = ranges;
  }

  /** The lines of the next range. */
  async next(): Promise<readonly string[]> {
    const [from, to] = this.ranges[this.position] as [number, number];
    if (!this.run || from < this.run.from || to > this.run.to) {
      // this range and those that follow closely
      let end = to;
      for (let k = this.position + 1; k < this.ranges.length; k++) {
        const [nextFrom, nextTo] = this.ranges[k] as [number, number];
        if (nextFrom - end > READ_GAP || nextTo - from > READ_SPAN) {
          break;
        }
        end = Math.max(end, nextTo);
      }
      this.run = { from, to: end, lines: await this.source.lines(from, end) };
    }
    this.position++;
    return this.run.lines.slice(from - this.run.from, to - this.run.from);
  }
}

/** A small block, aligned: the order-keeping pairs of similar lines with the most similarity in all. */
function align(block: DiffBlock, linesA: Line[], linesB: Line[]): DiffBlock[] {
  const n = linesA.length;
  const m = linesB.length;
  // score[i][j]: the best alignment of the first i lines of A and the first j of B
  const width = m + 1;
  const score = new Float64Array((n + 1) * width);
  const pairScore = new Float64Array(n * m);
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      const alike = similarity(linesA[i - 1] as Line, linesB[j - 1] as Line);
      pairScore[(i - 1) * m + (j - 1)] = alike;
      let best = Math.max(score[(i - 1) * width + j] as number, score[i * width + j - 1] as number);
      if (alike >= SIMILAR) {
        best = Math.max(best, (score[(i - 1) * width + j - 1] as number) + alike);
      }
      score[i * width + j] = best;
    }
  }
  // back from the end: the pairs, last first
  const pairs: Array<[number, number]> = [];
  let i = n;
  let j = m;
  while (i > 0 && j > 0) {
    const here = score[i * width + j] as number;
    const alike = pairScore[(i - 1) * m + (j - 1)] as number;
    if (alike >= SIMILAR && here === (score[(i - 1) * width + j - 1] as number) + alike) {
      pairs.push([i - 1, j - 1]);
      i--;
      j--;
    } else if (here === score[(i - 1) * width + j]) {
      i--;
    } else {
      j--;
    }
  }
  pairs.reverse();
  return blocksOf(block, pairs);
}

/** The blocks of a replaced block: runs of pairs are replaced, the lines between them removed and added. */
function blocksOf(block: DiffBlock, pairs: Array<[number, number]>): DiffBlock[] {
  const result: DiffBlock[] = [];
  let ia = 0;
  let ib = 0;
  const gap = (toA: number, toB: number) => {
    if (toA > ia) {
      result.push({
        kind: 'delete',
        aStart: block.aStart + ia,
        aEnd: block.aStart + toA,
        bStart: block.bStart + ib,
        bEnd: block.bStart + ib,
      });
    }
    if (toB > ib) {
      result.push({
        kind: 'insert',
        aStart: block.aStart + toA,
        aEnd: block.aStart + toA,
        bStart: block.bStart + ib,
        bEnd: block.bStart + toB,
      });
    }
  };
  for (const [pa, pb] of pairs) {
    const last = result[result.length - 1];
    if (pa === ia && pb === ib && last?.kind === 'replace') {
      last.aEnd++;
      last.bEnd++;
    } else {
      gap(pa, pb);
      result.push({
        kind: 'replace',
        aStart: block.aStart + pa,
        aEnd: block.aStart + pa + 1,
        bStart: block.bStart + pb,
        bEnd: block.bStart + pb + 1,
      });
    }
    ia = pa + 1;
    ib = pb + 1;
  }
  gap(block.aEnd - block.aStart, block.bEnd - block.bStart);
  return result;
}

/** A large block, judged from a sample of its lines paired by position: kept, or removed and added as a whole. */
async function judge(block: DiffBlock, a: LineSource, b: LineSource): Promise<DiffBlock[]> {
  const paired = Math.min(block.aEnd - block.aStart, block.bEnd - block.bStart);
  const count = Math.min(SAMPLES, paired);
  let alike = 0;
  for (let k = 0; k < count; k++) {
    const offset = Math.floor((k * paired) / count);
    const lineA = new Line(await a.line(block.aStart + offset));
    const lineB = new Line(await b.line(block.bStart + offset));
    if (similarity(lineA, lineB) >= SIMILAR) {
      alike++;
    }
  }
  if (alike * 2 >= count) {
    return [block];
  }
  return [
    { kind: 'delete', aStart: block.aStart, aEnd: block.aEnd, bStart: block.bStart, bEnd: block.bStart },
    { kind: 'insert', aStart: block.aEnd, aEnd: block.aEnd, bStart: block.bStart, bEnd: block.bEnd },
  ];
}
