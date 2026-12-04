import type { TreeDiff } from '../diff/tree/diff.ts';
import { childOf, displayWildcard, nodeAt, wildcardPointer, type JsonArray, type JsonNode } from '../model/tree.ts';

/**
 * Suggests matching arrays by a key: when changed objects of an array were paired by position (the default), but
 * they carry a member that identifies them - unique, in (almost) every element, mostly the same values in A and B -
 * and the pairs disagree on it, an element was inserted or removed and everything after it is compared with its
 * neighbour. Matching by that member fixes it.
 */

export interface KeySuggestion {
  /** the rule's path: `/records`, `/orders/*\/lines` */
  path: string;
  /** `$.records`, `$.orders[*].lines` */
  display: string;
  key: string;
  /** objects paired by position whose keys differ (in the sampled pairs) */
  mismatched: number;
  /** objects paired by position in all arrays of the path */
  paired: number;
}

/** Arrays per path whose members are examined. */
const ARRAYS_PER_PATH = 20;
/** Elements per array whose members are candidates. */
const CANDIDATE_ELEMENTS = 50;
/** Usual names of identifying members, best first; then anything ending in `id` (`productId`). */
const PREFERRED = ['id', '_id', 'uuid', 'guid', 'key', 'code', 'sku', 'ean', 'isbn'];

/** A tie-breaker between members that identify the elements equally well. */
function preference(key: string): number {
  const rank = PREFERRED.indexOf(key.toLowerCase());
  if (rank >= 0) {
    return 0.001 * (PREFERRED.length + 1 - rank);
  }
  return /id$/i.test(key) ? 0.0005 : 0;
}
const MAX_SUGGESTIONS = 5;

export function suggestArrayKeys(diff: TreeDiff, rootA: JsonNode | null, rootB: JsonNode | null): KeySuggestion[] {
  if (!rootA || !rootB || diff.positional.length === 0) {
    return [];
  }
  const byPath = new Map<string, typeof diff.positional>();
  for (const entry of diff.positional) {
    const path = wildcardPointer(rootB, entry.pathB);
    const list = byPath.get(path) ?? [];
    list.push(entry);
    byPath.set(path, list);
  }
  const suggestions: KeySuggestion[] = [];
  for (const [path, entries] of byPath) {
    const arrays = entries.slice(0, ARRAYS_PER_PATH).flatMap((entry) => {
      const a = nodeAt(rootA, entry.pathA);
      const b = nodeAt(rootB, entry.pathB);
      return a?.type === 'array' && b?.type === 'array' ? [{ a, b, sample: entry.sample }] : [];
    });
    const key = bestKey(arrays);
    if (key === null) {
      continue;
    }
    let mismatched = 0;
    for (const { a, b, sample } of arrays) {
      for (let i = 0; i < sample.length; i += 2) {
        if (keyValue(a.items[sample[i] as number], key) !== keyValue(b.items[sample[i + 1] as number], key)) {
          mismatched++;
        }
      }
    }
    if (mismatched > 0) {
      const paired = entries.reduce((sum, entry) => sum + entry.paired, 0);
      suggestions.push({ path, display: displayWildcard(path), key, mismatched, paired });
    }
  }
  return suggestions.sort((x, y) => y.paired - x.paired).slice(0, MAX_SUGGESTIONS);
}

/** A member's value as a comparable string (scalars only), or undefined. */
function keyValue(node: JsonNode | undefined, key: string): string | undefined {
  if (node?.type !== 'object') {
    return undefined;
  }
  const value = childOf(node, key);
  return value?.type === 'scalar' && value.kind !== 'null' ? value.value : undefined;
}

/**
 * The member that identifies the elements: a scalar in at least 90 % of the elements of both sides, unique on each
 * side, and at least half of B's values also in A. Ties go to the usual names (`id`, `sku`, `...Id`).
 */
function bestKey(arrays: Array<{ a: JsonArray; b: JsonArray }>): string | null {
  const candidates = new Set<string>();
  for (const { b } of arrays) {
    for (const element of b.items.slice(0, CANDIDATE_ELEMENTS)) {
      if (element.type === 'object') {
        element.keys.forEach((key, i) => {
          if (element.values[i]?.type === 'scalar') {
            candidates.add(key);
          }
        });
      }
    }
  }
  let best: { key: string; score: number } | null = null;
  for (const key of candidates) {
    const score = keyScore(arrays, key);
    if (score === null) {
      continue;
    }
    const preferred = preference(key);
    if (!best || score + preferred > best.score) {
      best = { key, score: score + preferred };
    }
  }
  return best?.key ?? null;
}

/** How well `key` identifies the elements (the share of B's values also in A), or null if it doesn't. */
function keyScore(arrays: Array<{ a: JsonArray; b: JsonArray }>, key: string): number | null {
  let shared = 0;
  let total = 0;
  for (const { a, b } of arrays) {
    const valuesA = uniqueValues(a, key);
    const valuesB = uniqueValues(b, key);
    if (!valuesA || !valuesB) {
      return null;
    }
    for (const value of valuesB) {
      if (valuesA.has(value)) {
        shared++;
      }
    }
    total += valuesB.size;
  }
  return total > 0 && shared >= total / 2 ? shared / total : null;
}

/** The values of `key` if they are unique and in at least 90 % of the elements, else null. */
function uniqueValues(array: JsonArray, key: string): Set<string> | null {
  const values = new Set<string>();
  let present = 0;
  for (const element of array.items) {
    const value = keyValue(element, key);
    if (value === undefined) {
      continue;
    }
    present++;
    values.add(value);
    if (values.size !== present) {
      return null;
    }
  }
  return present >= array.items.length * 0.9 && present > 0 ? values : null;
}
