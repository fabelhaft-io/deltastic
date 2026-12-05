import { flatCopy } from '../../formats/pool.ts';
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
 * - large blocks (or once the work budget for aligning is used up) are judged as a whole from a sample of lines
 *   paired by position: mostly similar - kept as they are; else removed and added
 * - once the whole work budget is used up, the remaining blocks are kept as they are (paired by position)
 *
 * Then every modified line is a change of its own: a replaced block becomes one block per pair (`splitPairs`), and
 * what is left over on the longer side (paired by position) is removed or added. Only blocks of more than
 * `SPLIT_MAX` pairs stay one block, so a huge block doesn't become millions of changes.
 *
 * The budget counts work, not line pairs: about one step per character compared (`Work`), so blocks of long lines
 * use it up sooner, and the worst case stays at a few seconds. Checkpoints follow the work done, too.
 *
 * Works on a `LineSource`, so in index mode only the lines of changed blocks are read back.
 */

/** Two lines are similar from this Dice coefficient of their character pairs on. */
export const SIMILAR = 0.5;
/** Blocks up to this many line pairs (A lines x B lines) are aligned line by line... */
const MAX_CELLS = 2500;
/** ...up to this many line pairs in all (this bounds what is read for aligning). */
const CELL_BUDGET = 5_000_000;
/** How much work pairing may do (see `Work`): for aligning, and in all (aligning and judging). */
export interface PairingBudget {
  align: number;
  total: number;
}

/**
 * Aligning: 2-3 s (4 M lines with 400k small changed blocks need ~470 M), later blocks are judged; in all: 3-4 s,
 * later blocks are kept as they are.
 */
export const PAIRING_BUDGET: PairingBudget = { align: 600_000_000, total: 750_000_000 };
/** Work between two checkpoints (a few milliseconds). */
const CHECKPOINT_WORK = 500_000;
/** Work of a block to align or judge, besides its lines... */
const BLOCK_WORK = 128;
/** ...and of each line read and profiled for it, besides its characters. */
const LINE_WORK = 32;
/** Replaced blocks up to this many pairs become one block per pair. */
export const SPLIT_MAX = 2000;
/** Line pairs sampled from a large block. */
const SAMPLES = 64;
/** Characters of a line that count: the first and last half of this (long lines differ in their ends, too). */
const PROFILE_CHARS = 1000;
/** Longer lines are copied into their profile, so a `Line` never keeps the long line itself alive. */
const COPY_CHARS = 4 * PROFILE_CHARS;
/** Lines of blocks to align are read in runs: blocks at most this many lines apart are read together... */
const READ_GAP = 256;
/** ...as long as a run spans at most this many lines. */
const READ_SPAN = 8192;

/**
 * The work done so far, in steps of about one character compared (a few nanoseconds each), and the checkpoints
 * that go with it.
 */
export class Work {
  done = 0;
  private readonly ctx: TaskContext;
  private next = CHECKPOINT_WORK;

  constructor(ctx: TaskContext) {
    this.ctx = ctx;
  }

  /** Whether a checkpoint is due - cheap, for inner loops; then call `checkpoint`. */
  get due(): boolean {
    return this.done >= this.next;
  }

  async checkpoint(): Promise<void> {
    this.next = this.done + CHECKPOINT_WORK;
    await this.ctx.checkpoint();
  }
}

/**
 * A line as `similarity` compares it: trimmed, in lower case, at most `PROFILE_CHARS`; its character pairs (sorted)
 * are computed when needed.
 */
export class Line {
  readonly text: string;
  private sorted: Uint32Array | null = null;

  constructor(line: string) {
    const trimmed = line.trim();
    if (trimmed.length <= PROFILE_CHARS) {
      this.text = trimmed.toLowerCase();
      return;
    }
    // only the ends count: lower-case just them (a long line costs no more than a short one)
    const text = trimmed.slice(0, PROFILE_CHARS / 2).toLowerCase() + trimmed.slice(-PROFILE_CHARS / 2).toLowerCase();
    this.text = line.length > COPY_CHARS ? flatCopy(text) : text;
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
 *
 * With `work`, the characters compared are counted there.
 */
export function similarity(a: Line, b: Line, work: Work | null = null): number {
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
  if (work) {
    work.done += start + end;
  }
  if (lower >= SIMILAR) {
    return lower;
  }
  if (work) {
    // merging the sorted pairs, and (spread over the comparisons of a line) sorting them
    work.done += 2 * total;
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
  budget: PairingBudget = PAIRING_BUDGET,
): Promise<DiffBlock[]> {
  // what happens to each block, decided first: the blocks to align are read in runs
  let cellsLeft = CELL_BUDGET;
  const treatments = blocks.map((block): Treatment => {
    const cells = (block.aEnd - block.aStart) * (block.bEnd - block.bStart);
    if (block.kind !== 'replace' || cells === 1) {
      return 'keep';
    }
    if (cells <= MAX_CELLS && cells <= cellsLeft) {
      cellsLeft -= cells;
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
  const work = new Work(ctx);
  const result: DiffBlock[] = [];
  const total = blocks.length;
  ctx.progress('pair', 0, total);
  for (let index = 0; index < blocks.length; index++) {
    const block = blocks[index] as DiffBlock;
    let parts: DiffBlock[] | null = null;
    switch (treatments[index] as Treatment) {
      case 'keep':
        break;
      case 'align':
        if (work.done < budget.align) {
          const table = new AlignTable(await readerA.next(), await readerB.next(), work);
          // most blocks are filled at once; a large one pauses for checkpoints - and is judged if the work runs out
          while (!table.fill() && work.done < budget.align) {
            await work.checkpoint();
          }
          parts = table.complete ? blocksOf(block, table.pairs()) : null;
        } else {
          readerA.skip();
          readerB.skip();
        }
        parts ??= work.done < budget.total ? await judge(block, a, b, work) : null;
        break;
      case 'judge':
        parts = work.done < budget.total ? await judge(block, a, b, work) : null;
        break;
    }
    for (const part of parts ?? [block]) {
      splitPairs(part, result);
    }
    work.done++;
    if (work.due) {
      ctx.progress('pair', index, total);
      await work.checkpoint();
    }
  }
  ctx.progress('pair', total, total);
  return result;
}

/**
 * The lines of a list of ranges (in order), one range after the other, as `Line`s; ranges close to each other are
 * read together - in index mode one read of the file instead of one per block.
 */
class RunReader {
  private readonly source: LineSource;
  private readonly ranges: Array<[number, number]>;
  private position = 0;
  private run: { from: number; to: number; lines: Line[] } | null = null;

  constructor(source: LineSource, ranges: Array<[number, number]>) {
    this.source = source;
    this.ranges = ranges;
  }

  /** The lines of the next range. */
  async next(): Promise<Line[]> {
    const [from, to] = this.ranges[this.position] as [number, number];
    if (!this.run || from < this.run.from || to > this.run.to) {
      // this range and those that follow closely; only the lines of the ranges get a profile
      let end = to;
      let last = this.position;
      for (let k = this.position + 1; k < this.ranges.length; k++) {
        const [nextFrom, nextTo] = this.ranges[k] as [number, number];
        if (nextFrom - end > READ_GAP || nextTo - from > READ_SPAN) {
          break;
        }
        end = Math.max(end, nextTo);
        last = k;
      }
      const wanted = new Uint8Array(end - from);
      for (let k = this.position; k <= last; k++) {
        const [rangeFrom, rangeTo] = this.ranges[k] as [number, number];
        wanted.fill(1, rangeFrom - from, rangeTo - from);
      }
      this.run = null;
      this.run = { from, to: end, lines: await this.read(from, end, wanted) };
    }
    this.position++;
    return this.run.lines.slice(from - this.run.from, to - this.run.from);
  }

  /** Passes over the next range without reading it. */
  skip(): void {
    this.position++;
  }

  /**
   * Lines `[from, to)` as `Line`s (`wanted[i]` set) or `NO_LINE`, read in as many `lines` calls as the source
   * needs: only the profiles are kept.
   */
  private async read(from: number, to: number, wanted: Uint8Array): Promise<Line[]> {
    const lines: Line[] = [];
    while (from + lines.length < to) {
      const read = await this.source.lines(from + lines.length, to);
      if (read.length === 0) {
        // past the end of the source (not expected): empty lines
        lines.push(NO_LINE);
        continue;
      }
      for (const line of read) {
        lines.push(wanted[lines.length] === 1 ? new Line(line) : NO_LINE);
      }
    }
    return lines;
  }
}

/** The empty line: a placeholder for lines between the ranges of a run. */
const NO_LINE = new Line('');

/**
 * A small block, aligned: the order-keeping pairs of similar lines with the most similarity in all. `score[i][j]` is
 * the best alignment of the first i lines of A and the first j of B, filled cell by cell, pausing whenever a
 * checkpoint is due.
 */
class AlignTable {
  private readonly linesA: Line[];
  private readonly linesB: Line[];
  private readonly work: Work;
  private readonly score: Float64Array;
  private readonly pairScore: Float64Array;
  /** the next cell to fill */
  private i = 1;
  private j = 1;

  constructor(linesA: Line[], linesB: Line[], work: Work) {
    this.linesA = linesA;
    this.linesB = linesB;
    this.work = work;
    const n = linesA.length;
    const m = linesB.length;
    this.score = new Float64Array((n + 1) * (m + 1));
    this.pairScore = new Float64Array(n * m);
    // reading the lines and making their profiles, and the block itself (a block of short lines costs ~1 µs)
    work.done += BLOCK_WORK + LINE_WORK * (n + m);
    for (const line of linesA) {
      work.done += line.text.length;
    }
    for (const line of linesB) {
      work.done += line.text.length;
    }
  }

  /** All cells are filled. */
  get complete(): boolean {
    return this.i > this.linesA.length;
  }

  /** Fills cells until all are done (true) or a checkpoint is due (false). */
  fill(): boolean {
    const { linesA, linesB, score, pairScore, work } = this;
    const n = linesA.length;
    const m = linesB.length;
    const width = m + 1;
    for (; this.i <= n; this.i++, this.j = 1) {
      const i = this.i;
      for (; this.j <= m; this.j++) {
        const j = this.j;
        const alike = similarity(linesA[i - 1] as Line, linesB[j - 1] as Line, work);
        pairScore[(i - 1) * m + (j - 1)] = alike;
        let best = Math.max(score[(i - 1) * width + j] as number, score[i * width + j - 1] as number);
        if (alike >= SIMILAR) {
          best = Math.max(best, (score[(i - 1) * width + j - 1] as number) + alike);
        }
        score[i * width + j] = best;
        // a line pair costs a few steps even if its lines are told apart at once
        work.done += 4;
        if (work.due) {
          this.j++;
          return false;
        }
      }
    }
    return true;
  }

  /** The aligned pairs (A offset, B offset), in order: back from the end of the filled table. */
  pairs(): Array<[number, number]> {
    const { score, pairScore } = this;
    const m = this.linesB.length;
    const width = m + 1;
    const pairs: Array<[number, number]> = [];
    let i = this.linesA.length;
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
    return pairs.reverse();
  }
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

/**
 * A replaced block as one block per pair (by position), into `result`; lines left over on the longer side are
 * removed or added. Other blocks, and replaced blocks of more than `SPLIT_MAX` pairs, are pushed as they are.
 */
function splitPairs(block: DiffBlock, result: DiffBlock[]): void {
  const paired = Math.min(block.aEnd - block.aStart, block.bEnd - block.bStart);
  if (block.kind !== 'replace' || paired > SPLIT_MAX) {
    result.push(block);
    return;
  }
  for (let k = 0; k < paired; k++) {
    const aStart = block.aStart + k;
    const bStart = block.bStart + k;
    result.push({ kind: 'replace', aStart, aEnd: aStart + 1, bStart, bEnd: bStart + 1 });
  }
  const aStart = block.aStart + paired;
  const bStart = block.bStart + paired;
  if (block.aEnd > aStart) {
    result.push({ kind: 'delete', aStart, aEnd: block.aEnd, bStart, bEnd: bStart });
  } else if (block.bEnd > bStart) {
    result.push({ kind: 'insert', aStart, aEnd: aStart, bStart, bEnd: block.bEnd });
  }
}

/** A large block, judged from a sample of its lines paired by position: kept, or removed and added as a whole. */
async function judge(block: DiffBlock, a: LineSource, b: LineSource, work: Work): Promise<DiffBlock[]> {
  const paired = Math.min(block.aEnd - block.aStart, block.bEnd - block.bStart);
  const count = Math.min(SAMPLES, paired);
  let alike = 0;
  work.done += BLOCK_WORK;
  for (let k = 0; k < count; k++) {
    const offset = Math.floor((k * paired) / count);
    const lineA = new Line(await a.line(block.aStart + offset));
    const lineB = new Line(await b.line(block.bStart + offset));
    if (similarity(lineA, lineB, work) >= SIMILAR) {
      alike++;
    }
    // reading the lines and making their profiles
    work.done += 2 * LINE_WORK + lineA.text.length + lineB.text.length;
    if (work.due) {
      await work.checkpoint();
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
