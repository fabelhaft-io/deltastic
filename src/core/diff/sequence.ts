import type { TaskContext } from '../model/task.ts';

export type BlockKind = 'equal' | 'delete' | 'insert' | 'replace';

/** A run of the edit script: `a[aStart, aEnd)` corresponds to `b[bStart, bEnd)`. */
export interface DiffBlock {
  kind: BlockKind;
  aStart: number;
  aEnd: number;
  bStart: number;
  bEnd: number;
}

export interface SequenceDiff {
  blocks: DiffBlock[];
  /**
   * `false` if a region hit the work limit and was reported as replaced as a whole, although it shares some
   * elements: the result is correct, but not as fine-grained as it could be.
   */
  exact: boolean;
}

export interface SequenceDiffOptions {
  /** Split the problem at elements that occur exactly once in both ranges first (patience diff). Default true. */
  anchors?: boolean;
  /** Work budget of one Myers search, in (N + M) * D steps; above it the region counts as replaced. */
  workLimit?: number;
  /** Progress phase name; progress counts resolved elements of both sequences. */
  phase?: string;
  /**
   * All ids are in `[0, idCount)` (interned lines): large ranges then find their unique elements with a typed
   * array instead of a Map - 4 bytes per id instead of ~50 per distinct element.
   */
  idCount?: number;
}

export const DEFAULT_WORK_LIMIT = 100_000_000;

/**
 * Diffs two sequences of integers (interned lines or words): equal ids mean equal elements.
 *
 * 1. Common prefix and suffix are matched directly.
 * 2. Patience: elements unique in both ranges, in increasing order in both (longest increasing subsequence), are
 *    anchors; the gaps between them are diffed recursively. Fast on large inputs and close to what humans expect.
 * 3. Ranges without anchors: Myers' O((N+M)·D) algorithm, linear space (middle snake), with a work budget - a
 *    range that would exceed it is reported as replaced (`exact: false`), so nothing ever runs unbounded.
 *
 * The work is an explicit stack of ranges (no deep recursion) and calls `ctx.checkpoint()` regularly.
 */
export async function diffSequences(
  a: ArrayLike<number>,
  b: ArrayLike<number>,
  ctx: TaskContext,
  options: SequenceDiffOptions = {},
): Promise<SequenceDiff> {
  const useAnchors = options.anchors ?? true;
  const workLimit = options.workLimit ?? DEFAULT_WORK_LIMIT;
  const phase = options.phase ?? 'diff';
  const total = a.length + b.length;

  const matchA: number[] = [];
  const matchB: number[] = [];
  const matchLength: number[] = [];
  let exact = true;
  let resolved = 0;

  // ranges to process: a0, a1, b0, b1, anchors allowed (1) or Myers only (0)
  const stack: number[] = [0, a.length, 0, b.length, useAnchors ? 1 : 0];

  ctx.progress(phase, 0, total);
  while (stack.length > 0) {
    const withAnchors = stack.pop() === 1;
    let b1 = stack.pop() as number;
    let b0 = stack.pop() as number;
    let a1 = stack.pop() as number;
    let a0 = stack.pop() as number;

    // common prefix / suffix
    let prefix = 0;
    while (a0 + prefix < a1 && b0 + prefix < b1 && a[a0 + prefix] === b[b0 + prefix]) {
      prefix++;
    }
    if (prefix > 0) {
      matchA.push(a0);
      matchB.push(b0);
      matchLength.push(prefix);
      a0 += prefix;
      b0 += prefix;
    }
    let suffix = 0;
    while (a1 - suffix > a0 && b1 - suffix > b0 && a[a1 - suffix - 1] === b[b1 - suffix - 1]) {
      suffix++;
    }
    if (suffix > 0) {
      matchA.push(a1 - suffix);
      matchB.push(b1 - suffix);
      matchLength.push(suffix);
      a1 -= suffix;
      b1 -= suffix;
    }
    resolved += 2 * (prefix + suffix);

    if (a0 === a1 || b0 === b1) {
      // only deletions or only insertions left
      resolved += a1 - a0 + (b1 - b0);
    } else if (
      withAnchors &&
      (await pushAnchoredGaps(a, b, a0, a1, b0, b1, stack, matchA, matchB, matchLength, options.idCount, ctx))
    ) {
      // the gaps between the anchors are on the stack
    } else {
      const split = await bisect(a, b, a0, a1, b0, b1, workLimit, ctx);
      if (split.kind === 'split') {
        stack.push(a0, a0 + split.x, b0, b0 + split.y, 0, a0 + split.x, a1, b0 + split.y, b1, 0);
      } else {
        if (split.kind === 'budget') {
          exact = false;
        }
        resolved += a1 - a0 + (b1 - b0);
      }
    }

    ctx.progress(phase, resolved, total);
    await ctx.checkpoint();
  }

  return { blocks: toBlocks(a.length, b.length, matchA, matchB, matchLength), exact };
}

/**
 * Finds anchors (elements unique in both ranges, longest chain increasing in both) and pushes the gaps between
 * them; the anchors themselves become matches. Returns false if there are no anchors.
 */
async function pushAnchoredGaps(
  a: ArrayLike<number>,
  b: ArrayLike<number>,
  a0: number,
  a1: number,
  b0: number,
  b1: number,
  stack: number[],
  matchA: number[],
  matchB: number[],
  matchLength: number[],
  idCount: number | undefined,
  ctx: TaskContext,
): Promise<boolean> {
  // id -> its position if unique in the range, -1 if it occurs more than once
  const positionsA = await uniquePositions(a, a0, a1, idCount, ctx);
  const positionsB = await uniquePositions(b, b0, b1, idCount, ctx);

  // candidates in increasing a-position: unique in both ranges
  const candA: number[] = [];
  const candB: number[] = [];
  for (let i = a0; i < a1; i++) {
    const id = a[i] as number;
    if (positionsA.get(id) === i) {
      const j = positionsB.get(id);
      if (j !== undefined && j >= 0) {
        candA.push(i);
        candB.push(j);
      }
    }
  }
  if (candA.length === 0) {
    return false;
  }

  // longest increasing subsequence of the b-positions (patience sorting)
  const tails: number[] = []; // index into cand of the smallest tail of each length
  const previous = new Int32Array(candA.length);
  for (let c = 0; c < candB.length; c++) {
    const value = candB[c] as number;
    let low = 0;
    let high = tails.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if ((candB[tails[mid] as number] as number) < value) {
        low = mid + 1;
      } else {
        high = mid;
      }
    }
    previous[c] = low > 0 ? (tails[low - 1] as number) : -1;
    tails[low] = c;
  }
  const chain: number[] = [];
  for (let c = tails[tails.length - 1] as number; c >= 0; c = previous[c] as number) {
    chain.push(c);
  }
  chain.reverse();

  let gapA = a0;
  let gapB = b0;
  for (const c of chain) {
    const i = candA[c] as number;
    const j = candB[c] as number;
    if (i > gapA || j > gapB) {
      stack.push(gapA, i, gapB, j, 1);
    }
    matchA.push(i);
    matchB.push(j);
    matchLength.push(1);
    gapA = i + 1;
    gapB = j + 1;
  }
  if (a1 > gapA || b1 > gapB) {
    stack.push(gapA, a1, gapB, b1, 1);
  }
  return true;
}

interface Positions {
  /** the position of an id if unique in the range, -1 if repeated, undefined if absent */
  get(id: number): number | undefined;
}

/** Ranges at least this long (and an eighth of the id space) use a typed array for `uniquePositions`. */
const DENSE_RANGE = 1 << 16;
const ABSENT = -2;

class DensePositions implements Positions {
  private readonly positions: Int32Array;

  constructor(positions: Int32Array) {
    this.positions = positions;
  }

  get(id: number): number | undefined {
    const position = this.positions[id];
    return position === undefined || position === ABSENT ? undefined : position;
  }
}

async function uniquePositions(
  seq: ArrayLike<number>,
  start: number,
  end: number,
  idCount: number | undefined,
  ctx: TaskContext,
): Promise<Positions> {
  if (idCount !== undefined && end - start >= DENSE_RANGE && end - start >= idCount / 8) {
    const dense = new Int32Array(idCount).fill(ABSENT);
    for (let i = start; i < end; i++) {
      const id = seq[i] as number;
      dense[id] = dense[id] === ABSENT ? i : -1;
      if ((i & 0xffff) === 0) {
        await ctx.checkpoint();
      }
    }
    return new DensePositions(dense);
  }
  const positions = new Map<number, number>();
  for (let i = start; i < end; i++) {
    const id = seq[i] as number;
    positions.set(id, positions.has(id) ? -1 : i);
    if ((i & 0xffff) === 0) {
      await ctx.checkpoint();
    }
  }
  return positions;
}

type Bisection = { kind: 'split'; x: number; y: number } | { kind: 'disjoint' } | { kind: 'budget' };

/**
 * Myers' middle snake (as in diff-match-patch's `diff_bisect`, on integer arrays): searches forward from the start
 * and backward from the end until the paths overlap, and returns the split point. `disjoint` = the ranges share
 * no element (replacing is exact), `budget` = the work limit was reached first.
 */
async function bisect(
  a: ArrayLike<number>,
  b: ArrayLike<number>,
  a0: number,
  a1: number,
  b0: number,
  b1: number,
  workLimit: number,
  ctx: TaskContext,
): Promise<Bisection> {
  const n = a1 - a0;
  const m = b1 - b0;
  const maxD = Math.ceil((n + m) / 2);
  const dLimit = Math.max(16, Math.floor(workLimit / (n + m)));
  const dCap = Math.min(maxD, dLimit);
  const offset = dCap;
  const length = 2 * dCap + 2;
  const v1 = new Int32Array(length).fill(-1);
  const v2 = new Int32Array(length).fill(-1);
  v1[offset + 1] = 0;
  v2[offset + 1] = 0;
  const delta = n - m;
  const front = delta % 2 !== 0;
  let k1start = 0;
  let k1end = 0;
  let k2start = 0;
  let k2end = 0;

  for (let d = 0; d < dCap; d++) {
    if ((d & 15) === 0) {
      await ctx.checkpoint();
    }
    for (let k1 = -d + k1start; k1 <= d - k1end; k1 += 2) {
      const k1Offset = offset + k1;
      let x1: number;
      if (k1 === -d || (k1 !== d && (v1[k1Offset - 1] as number) < (v1[k1Offset + 1] as number))) {
        x1 = v1[k1Offset + 1] as number;
      } else {
        x1 = (v1[k1Offset - 1] as number) + 1;
      }
      let y1 = x1 - k1;
      while (x1 < n && y1 < m && a[a0 + x1] === b[b0 + y1]) {
        x1++;
        y1++;
      }
      v1[k1Offset] = x1;
      if (x1 > n) {
        k1end += 2;
      } else if (y1 > m) {
        k1start += 2;
      } else if (front) {
        const k2Offset = offset + delta - k1;
        if (k2Offset >= 0 && k2Offset < length && v2[k2Offset] !== -1) {
          const x2 = n - (v2[k2Offset] as number);
          if (x1 >= x2) {
            return { kind: 'split', x: x1, y: y1 };
          }
        }
      }
    }
    for (let k2 = -d + k2start; k2 <= d - k2end; k2 += 2) {
      const k2Offset = offset + k2;
      let x2: number;
      if (k2 === -d || (k2 !== d && (v2[k2Offset - 1] as number) < (v2[k2Offset + 1] as number))) {
        x2 = v2[k2Offset + 1] as number;
      } else {
        x2 = (v2[k2Offset - 1] as number) + 1;
      }
      let y2 = x2 - k2;
      while (x2 < n && y2 < m && a[a1 - x2 - 1] === b[b1 - y2 - 1]) {
        x2++;
        y2++;
      }
      v2[k2Offset] = x2;
      if (x2 > n) {
        k2end += 2;
      } else if (y2 > m) {
        k2start += 2;
      } else if (!front) {
        const k1Offset = offset + delta - k2;
        if (k1Offset >= 0 && k1Offset < length && v1[k1Offset] !== -1) {
          const x1 = v1[k1Offset] as number;
          const y1 = offset + x1 - k1Offset;
          if (x1 >= n - x2) {
            return { kind: 'split', x: x1, y: y1 };
          }
        }
      }
    }
  }
  return dCap === maxD ? { kind: 'disjoint' } : { kind: 'budget' };
}

/** Turns unordered matches into the full, ordered block list (equal / delete / insert / replace). */
function toBlocks(
  lengthA: number,
  lengthB: number,
  matchA: number[],
  matchB: number[],
  matchLength: number[],
): DiffBlock[] {
  const order = Array.from(matchA.keys()).sort((x, y) => (matchA[x] as number) - (matchA[y] as number));
  const blocks: DiffBlock[] = [];
  let ia = 0;
  let ib = 0;

  const gap = (aEnd: number, bEnd: number) => {
    if (aEnd > ia || bEnd > ib) {
      const kind: BlockKind = aEnd > ia && bEnd > ib ? 'replace' : aEnd > ia ? 'delete' : 'insert';
      blocks.push({ kind, aStart: ia, aEnd, bStart: ib, bEnd });
    }
  };

  for (const index of order) {
    const ma = matchA[index] as number;
    const mb = matchB[index] as number;
    const len = matchLength[index] as number;
    gap(ma, mb);
    const last = blocks[blocks.length - 1];
    if (last && last.kind === 'equal' && last.aEnd === ma && last.bEnd === mb) {
      last.aEnd += len;
      last.bEnd += len;
    } else {
      blocks.push({ kind: 'equal', aStart: ma, aEnd: ma + len, bStart: mb, bEnd: mb + len });
    }
    ia = ma + len;
    ib = mb + len;
  }
  gap(lengthA, lengthB);
  return blocks;
}
