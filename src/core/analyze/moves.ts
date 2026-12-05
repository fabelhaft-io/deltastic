import { longestIncreasing, type TreeChange } from '../diff/tree/diff.ts';
import { ROW, type TableDiff } from '../diff/table/diff.ts';
import { displayPath, nodeAt, parsePointer, type JsonNode, type PathStyle } from '../model/tree.ts';

/**
 * The moves view (CLAUDE.md, "Visualizations"): elements of one array (or rows of a table matched by key) that are
 * in another order - each a line from its position in A to its position in B. A sample of lines, never all.
 */

export interface MovesSummary {
  /** the array (`$.items`), or `rows` */
  label: string;
  lengthA: number;
  lengthB: number;
  /** elements in another order */
  moved: number;
  /** rows in both tables (moved or not); null for an array (the tree diff doesn't keep the pairs) */
  matched: number | null;
  /** tree: how many arrays have moves in the group (the one with the most is shown) */
  arrays: number;
  /** positions of moved elements, `[a0, b0, a1, b1, ...]`, 0-based */
  pairs: number[];
  sampled: boolean;
}

const MAX_LINES = 2000;

function sample(pairs: Array<[number, number]>): { pairs: number[]; sampled: boolean } {
  const step = Math.max(1, Math.ceil(pairs.length / MAX_LINES));
  const out: number[] = [];
  for (let i = 0; i < pairs.length; i += step) {
    const [a, b] = pairs[i] as [number, number];
    out.push(a, b);
  }
  return { pairs: out, sampled: step > 1 };
}

const parentOf = (pointer: string) => pointer.slice(0, pointer.lastIndexOf('/'));
const lastIndex = (pointer: string) => Number(parsePointer(pointer).at(-1));

/** The moves of a group of `moved` changes: the array with the most of them. Null if none. */
export function treeMoves(
  changes: readonly TreeChange[],
  rootA: JsonNode | null,
  rootB: JsonNode | null,
  style: PathStyle,
): MovesSummary | null {
  const byArray = new Map<string, { parentA: string; pairs: Array<[number, number]> }>();
  for (const change of changes) {
    if (change.kind !== 'moved' || change.pathA === undefined) {
      continue;
    }
    const parentB = parentOf(change.path);
    const entry = byArray.get(parentB) ?? { parentA: parentOf(change.pathA), pairs: [] };
    entry.pairs.push([lastIndex(change.pathA), lastIndex(change.path)]);
    byArray.set(parentB, entry);
  }
  let best: [string, { parentA: string; pairs: Array<[number, number]> }] | null = null;
  for (const entry of byArray) {
    if (!best || entry[1].pairs.length > best[1].pairs.length) {
      best = entry;
    }
  }
  if (!best || !rootA || !rootB) {
    return null;
  }
  const [parentB, { parentA, pairs }] = best;
  const arrayA = nodeAt(rootA, parentA);
  const arrayB = nodeAt(rootB, parentB);
  const lengthA = arrayA?.type === 'array' ? arrayA.items.length : 0;
  const lengthB = arrayB?.type === 'array' ? arrayB.items.length : 0;
  pairs.sort((x, y) => x[1] - y[1]);
  return {
    label: displayPath(parentB, rootB, style),
    lengthA,
    lengthB,
    moved: pairs.length,
    matched: null,
    arrays: byArray.size,
    ...sample(pairs),
  };
}

/**
 * The rows of a table matched by key that are in another order in B: those off the longest run in A's order. Null
 * if the rows are matched by position (then order is what pairs them) or nothing moved.
 */
export function tableMoves(diff: TableDiff, rowsA: number, rowsB: number): MovesSummary | null {
  if (diff.keyColumns.length === 0) {
    return null;
  }
  const a: number[] = [];
  const b: number[] = [];
  for (let merged = 0; merged < diff.state.length; merged++) {
    const state = diff.state[merged];
    if (state === ROW.SAME || state === ROW.CHANGED) {
      a.push(diff.rowA[merged] as number);
      b.push(diff.rowB[merged] as number);
    }
  }
  // merged rows follow B's order; what keeps A's order is the longest increasing run of A positions
  const order = b.map((_, i) => i).sort((x, y) => (b[x] as number) - (b[y] as number));
  const inOrder = longestIncreasing(order.map((i) => a[i] as number));
  const moved: Array<[number, number]> = [];
  order.forEach((i, k) => {
    if (!inOrder[k]) {
      moved.push([a[i] as number, b[i] as number]);
    }
  });
  if (moved.length === 0) {
    return null;
  }
  return {
    label: 'rows',
    lengthA: rowsA,
    lengthB: rowsB,
    moved: moved.length,
    matched: a.length,
    arrays: 1,
    ...sample(moved),
  };
}
