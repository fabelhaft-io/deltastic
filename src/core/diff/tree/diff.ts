import {
  childPath,
  toPointer,
  type JsonArray,
  type JsonNode,
  type JsonObject,
  type PathRef,
} from '../../model/tree.ts';
import type { TreeBudget } from '../../model/budget.ts';
import type { TaskContext } from '../../model/task.ts';
import { TreeNormalizer, type ArrayRule, type TreeDiffOptions } from '../../normalize/tree.ts';
import { identifyingKey, keyValue } from './identity.ts';
import { diffSequences } from '../sequence.ts';

/**
 * The structural diff of two trees (CLAUDE.md, "Format rules"): object key order never counts; arrays per path by
 * position (aligned like lines), as a set, or matched by a key field. Works on the subtree hashes of
 * `TreeNormalizer`, so equal subtrees are skipped at once and arrays are aligned in linear-ish time. Iterative
 * (no recursion), with checkpoints.
 */

export type TreeChangeKind = 'added' | 'removed' | 'changed' | 'moved';

export interface TreeChange {
  kind: TreeChangeKind;
  /**
   * JSON Pointer of the place in B; for `removed`, where it would be in B (the parent's B path, then the key or
   * the element's index in A) - so a change is shown under the element it belongs to, even if that moved
   */
  path: string;
  /**
   * JSON Pointer into A; for `moved`, where the element was; for `added`, the parent's A path, then the key or the
   * element's index in B (keys as A spells them matter for JSON Patch with `ignoreKeyCase`)
   */
  pathA?: string;
  a: JsonNode | null;
  b: JsonNode | null;
}

export interface TreeStats {
  added: number;
  removed: number;
  changed: number;
  moved: number;
}

export interface TreeDiff {
  changes: TreeChange[];
  stats: TreeStats;
  /** `false` if an array was too different to align element by element (see `SequenceDiff.exact`) */
  exact: boolean;
  /**
   * Arrays without a rule whose changed objects were paired by position, or removed and added - if they have an
   * identifying key, matching by it may fit better (see `suggestArrayKeys`). At most `MAX_POSITIONAL` arrays.
   */
  positional: PositionalPairs[];
}

export interface PositionalPairs {
  pathA: string;
  pathB: string;
  /** objects paired by position */
  paired: number;
  /** a sample of the pairs: A index, B index, A index, ... */
  sample: number[];
  /** samples of the objects only A has (removed) and only B has (added): their indices */
  onlyA: number[];
  onlyB: number[];
}

const MAX_POSITIONAL = 1000;
const MAX_SAMPLE_PAIRS = 1000;

type Task =
  | { pair: true; a: JsonNode; b: JsonNode; pathA: PathRef | null; pathB: PathRef | null }
  | { pair: false; change: TreeChange };

const CHECK_EVERY = 4096;

/** Diffs two trees. With a `budget`, every change takes from it: a `BudgetError` once it is used up. */
export async function diffTrees(
  a: JsonNode | null,
  b: JsonNode | null,
  options: TreeDiffOptions,
  ctx: TaskContext,
  budget: TreeBudget | null = null,
): Promise<TreeDiff> {
  const normalizer = new TreeNormalizer(options);
  const total = (a ? normalizer.hash(a) : 0) + (b ? normalizer.hash(b) : 0);
  const changes: TreeChange[] = [];
  const stats: TreeStats = { added: 0, removed: 0, changed: 0, moved: 0 };
  let exact = true;
  const positional: PositionalPairs[] = [];
  const record = (change: TreeChange) => {
    budget?.takeChange();
    changes.push(change);
    stats[change.kind]++;
  };

  if (!a || !b) {
    if (a) {
      record({ kind: 'removed', path: '', a, b: null });
    } else if (b) {
      record({ kind: 'added', path: '', a: null, b });
    }
    return { changes, stats, exact, positional };
  }

  const stack: Task[] = [{ pair: true, a, b, pathA: null, pathB: null }];
  let done = 0;
  while (stack.length > 0) {
    const task = stack.pop() as Task;
    if (!task.pair) {
      record(task.change);
      continue;
    }
    if (++done % CHECK_EVERY === 0) {
      ctx.progress('compare', Math.min(done * 2, total), total);
      await ctx.checkpoint();
    }
    const { a: nodeA, b: nodeB, pathA, pathB } = task;
    if (nodeA.hash === nodeB.hash) {
      continue;
    }
    // children are pushed in reverse, so changes come out in document order
    let tasks: Task[];
    if (nodeA.type === 'object' && nodeB.type === 'object') {
      tasks = diffObjects(nodeA, nodeB, pathA, pathB, normalizer);
    } else if (nodeA.type === 'array' && nodeB.type === 'array') {
      const result = await diffArrays(nodeA, nodeB, pathA, pathB, normalizer, ctx);
      exact &&= result.exact;
      tasks = result.tasks;
      const { evidence } = result;
      // two pairs, or a removed and an added object: an identifying key could tell whether they belong together
      const worth =
        evidence !== null && (evidence.sample.length >= 4 || (evidence.onlyA.length > 0 && evidence.onlyB.length > 0));
      if (worth && positional.length < MAX_POSITIONAL) {
        positional.push({ pathA: toPointer(pathA), pathB: toPointer(pathB), paired: result.paired, ...evidence });
      }
    } else {
      tasks = [
        {
          pair: false,
          change: { kind: 'changed', path: toPointer(pathB), pathA: toPointer(pathA), a: nodeA, b: nodeB },
        },
      ];
    }
    for (let i = tasks.length - 1; i >= 0; i--) {
      stack.push(tasks[i] as Task);
    }
  }
  ctx.progress('compare', total, total);
  return { changes, stats, exact, positional };
}

function diffObjects(
  a: JsonObject,
  b: JsonObject,
  pathA: PathRef | null,
  pathB: PathRef | null,
  normalizer: TreeNormalizer,
): Task[] {
  const membersA = normalizer.members(a, pathA);
  const membersB = normalizer.members(b, pathB);
  const tasks: Task[] = [];
  // B's order first (pairs and additions), then what only A has
  for (const [key, indexB] of membersB) {
    const childB = b.values[indexB] as JsonNode;
    const keyB = b.keys[indexB] as string;
    const indexA = membersA.get(key);
    if (indexA === undefined) {
      tasks.push(added(childPath(pathB, keyB), childPath(pathA, keyB), childB));
    } else {
      tasks.push({
        pair: true,
        a: a.values[indexA] as JsonNode,
        b: childB,
        pathA: childPath(pathA, a.keys[indexA] as string),
        pathB: childPath(pathB, keyB),
      });
    }
  }
  for (const [key, indexA] of membersA) {
    if (!membersB.has(key)) {
      const keyA = a.keys[indexA] as string;
      tasks.push(removed(childPath(pathA, keyA), childPath(pathB, keyA), a.values[indexA] as JsonNode));
    }
  }
  return tasks;
}

async function diffArrays(
  a: JsonArray,
  b: JsonArray,
  pathA: PathRef | null,
  pathB: PathRef | null,
  normalizer: TreeNormalizer,
  ctx: TaskContext,
): Promise<{ tasks: Task[]; exact: boolean; paired: number; evidence: PositionalEvidence | null }> {
  const rule = normalizer.arrayRule(pathB);
  if (rule?.mode === 'set' || (!rule && normalizer.options.ignoreOrder)) {
    return { tasks: diffSet(a, b, pathA, pathB), exact: true, paired: 0, evidence: null };
  }
  if (rule?.mode === 'key' && rule.key !== undefined) {
    return { tasks: diffByKey(a, b, pathA, pathB, rule, normalizer), exact: true, paired: 0, evidence: null };
  }
  const result = await diffByPosition(a, b, pathA, pathB, ctx);
  // with an explicit "by position" rule, nothing to suggest
  return rule ? { ...result, evidence: null } : result;
}

type PositionalEvidence = Pick<PositionalPairs, 'sample' | 'onlyA' | 'onlyB'>;

const item = (path: PathRef | null, index: number) => childPath(path, String(index));
const added = (pathB: PathRef, pathA: PathRef, node: JsonNode): Task => ({
  pair: false,
  change: { kind: 'added', path: toPointer(pathB), pathA: toPointer(pathA), a: null, b: node },
});
const removed = (pathA: PathRef, pathB: PathRef, node: JsonNode): Task => ({
  pair: false,
  change: { kind: 'removed', path: toPointer(pathB), pathA: toPointer(pathA), a: node, b: null },
});

/** Order matters: elements are aligned by their hashes with the sequence diff, then compared pairwise. */
async function diffByPosition(
  a: JsonArray,
  b: JsonArray,
  pathA: PathRef | null,
  pathB: PathRef | null,
  ctx: TaskContext,
): Promise<{ tasks: Task[]; exact: boolean; paired: number; evidence: PositionalEvidence }> {
  const ids = new Map<number, number>();
  const intern = (node: JsonNode) => {
    let id = ids.get(node.hash);
    if (id === undefined) {
      id = ids.size;
      ids.set(node.hash, id);
    }
    return id;
  };
  const idsA = Int32Array.from(a.items, intern);
  const idsB = Int32Array.from(b.items, intern);
  const { blocks, exact } = await diffSequences(idsA, idsB, ctx, { phase: 'compare' });
  const tasks: Task[] = [];
  let pairedObjects = 0;
  const sample: number[] = [];
  const onlyA: number[] = [];
  const onlyB: number[] = [];
  const note = (list: number[], index: number, node: JsonNode | undefined) => {
    if (node?.type === 'object' && list.length < MAX_SAMPLE_PAIRS) {
      list.push(index);
    }
  };
  for (const block of blocks) {
    if (block.kind === 'equal') {
      continue;
    }
    const lengthA = block.aEnd - block.aStart;
    const lengthB = block.bEnd - block.bStart;
    const paired = Math.min(lengthA, lengthB);
    // inside a replaced block, elements are paired by position and compared in depth
    for (let i = 0; i < paired; i++) {
      const indexA = block.aStart + i;
      const indexB = block.bStart + i;
      if (a.items[indexA]?.type === 'object' && b.items[indexB]?.type === 'object') {
        pairedObjects++;
        if (sample.length < MAX_SAMPLE_PAIRS * 2) {
          sample.push(indexA, indexB);
        }
      }
      tasks.push({
        pair: true,
        a: a.items[indexA] as JsonNode,
        b: b.items[indexB] as JsonNode,
        pathA: item(pathA, indexA),
        pathB: item(pathB, indexB),
      });
    }
    for (let i = paired; i < lengthB; i++) {
      note(onlyB, block.bStart + i, b.items[block.bStart + i]);
      tasks.push(
        added(item(pathB, block.bStart + i), item(pathA, block.bStart + i), b.items[block.bStart + i] as JsonNode),
      );
    }
    for (let i = paired; i < lengthA; i++) {
      const index = block.aStart + i;
      note(onlyA, index, a.items[index]);
      tasks.push(removed(item(pathA, index), item(pathB, index), a.items[index] as JsonNode));
    }
  }
  return { tasks, exact, paired: pairedObjects, evidence: { sample, onlyA, onlyB } };
}

/** Order doesn't matter: equal elements are matched (as a multiset), the rest is removed / added. */
function diffSet(a: JsonArray, b: JsonArray, pathA: PathRef | null, pathB: PathRef | null): Task[] {
  // per hash: A's elements, and how many of them are matched (a cursor, not shift(): linear with duplicates)
  const available = new Map<number, { indices: number[]; next: number }>();
  a.items.forEach((node, index) => {
    const entry = available.get(node.hash);
    if (entry) {
      entry.indices.push(index);
    } else {
      available.set(node.hash, { indices: [index], next: 0 });
    }
  });
  const matchedA = new Uint8Array(a.items.length);
  const tasks: Task[] = [];
  const leftB: number[] = [];
  b.items.forEach((node, index) => {
    const entry = available.get(node.hash);
    const match = entry?.indices[entry.next];
    if (entry && match !== undefined) {
      entry.next++;
      matchedA[match] = 1;
    } else {
      leftB.push(index);
    }
  });
  const leftA: number[] = [];
  a.items.forEach((_, index) => {
    if (!matchedA[index]) {
      leftA.push(index);
    }
  });
  // what is left on both sides: paired by a member that identifies the elements, if there is one, and compared in
  // depth - a changed element is a change, not a removal plus an addition
  const pairs = new Map<number, number>();
  if (leftA.length > 0 && leftB.length > 0) {
    const nodesA = leftA.map((index) => a.items[index] as JsonNode);
    const nodesB = leftB.map((index) => b.items[index] as JsonNode);
    // leftovers may include elements without the key: half of them having it is enough
    const key = identifyingKey([{ a: nodesA, b: nodesB }], 0.5);
    if (key !== null) {
      const byKey = new Map<string, number>();
      leftA.forEach((index, i) => {
        const value = keyValue(nodesA[i], key);
        if (value !== undefined) {
          byKey.set(value, index);
        }
      });
      leftB.forEach((index, i) => {
        const value = keyValue(nodesB[i], key);
        const match = value === undefined ? undefined : byKey.get(value);
        if (match !== undefined) {
          pairs.set(index, match);
          byKey.delete(value as string);
          matchedA[match] = 2;
        }
      });
    }
  }
  for (const index of leftB) {
    const match = pairs.get(index);
    const node = b.items[index] as JsonNode;
    if (match === undefined) {
      tasks.push(added(item(pathB, index), item(pathA, index), node));
    } else {
      tasks.push({
        pair: true,
        a: a.items[match] as JsonNode,
        b: node,
        pathA: item(pathA, match),
        pathB: item(pathB, index),
      });
    }
  }
  for (const index of leftA) {
    if (matchedA[index] !== 2) {
      tasks.push(removed(item(pathA, index), item(pathB, index), a.items[index] as JsonNode));
    }
  }
  return tasks;
}

/**
 * Elements matched by the value of a key member: matched pairs are compared in depth; elements whose relative
 * order changed (not on the longest increasing run of A positions) are reported as moved. Elements without the
 * key, or with a key seen before, are only added / removed. Linear apart from the O(n log n) run.
 */
function diffByKey(
  a: JsonArray,
  b: JsonArray,
  pathA: PathRef | null,
  pathB: PathRef | null,
  rule: ArrayRule,
  normalizer: TreeNormalizer,
): Task[] {
  const keyOf = (node: JsonNode): string | undefined => {
    if (node.type !== 'object') {
      return undefined;
    }
    const index = normalizer.members(node, null).get(normalizer.memberKey(rule.key as string));
    const value = index === undefined ? undefined : node.values[index];
    return value?.type === 'scalar' ? value.value : undefined;
  };
  const indexA = new Map<string, number>();
  a.items.forEach((node, index) => {
    const key = keyOf(node);
    if (key !== undefined && !indexA.has(key)) {
      indexA.set(key, index);
    }
  });

  // matches in B order; the A positions of those that kept their relative order
  const matchesB: number[] = [];
  const matchesA: number[] = [];
  const matchedA = new Uint8Array(a.items.length);
  const tasks: Task[] = [];
  b.items.forEach((node, index) => {
    const key = keyOf(node);
    const match = key === undefined ? undefined : indexA.get(key);
    if (match === undefined || matchedA[match]) {
      tasks.push(added(item(pathB, index), item(pathA, index), node));
      return;
    }
    matchedA[match] = 1;
    matchesB.push(index);
    matchesA.push(match);
  });
  const stays = longestIncreasing(matchesA);
  const ordered: Task[] = [];
  matchesB.forEach((indexB, i) => {
    const matchA = matchesA[i] as number;
    const nodeA = a.items[matchA] as JsonNode;
    const nodeB = b.items[indexB] as JsonNode;
    if (!stays[i] && !normalizer.options.ignoreOrder) {
      ordered.push({
        pair: false,
        change: {
          kind: 'moved',
          path: toPointer(item(pathB, indexB)),
          pathA: toPointer(item(pathA, matchA)),
          a: nodeA,
          b: nodeB,
        },
      });
    }
    ordered.push({ pair: true, a: nodeA, b: nodeB, pathA: item(pathA, matchA), pathB: item(pathB, indexB) });
  });
  a.items.forEach((node, index) => {
    if (!matchedA[index]) {
      tasks.push(removed(item(pathA, index), item(pathB, index), node));
    }
  });
  return [...ordered, ...tasks];
}

/** Marks the elements of one longest strictly increasing subsequence (patience sorting, O(n log n)). */
export function longestIncreasing(values: number[]): Uint8Array {
  const n = values.length;
  const tails: number[] = [];
  const previous = new Int32Array(n).fill(-1);
  for (let i = 0; i < n; i++) {
    const value = values[i] as number;
    let low = 0;
    let high = tails.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if ((values[tails[mid] as number] as number) < value) {
        low = mid + 1;
      } else {
        high = mid;
      }
    }
    if (low > 0) {
      previous[i] = tails[low - 1] as number;
    }
    tails[low] = i;
  }
  const marks = new Uint8Array(n);
  for (let at = tails.length > 0 ? (tails[tails.length - 1] as number) : -1; at >= 0; at = previous[at] as number) {
    marks[at] = 1;
  }
  return marks;
}
