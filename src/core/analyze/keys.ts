import type { TreeDiff } from '../diff/tree/diff.ts';
import { identifyingKey, keyValue } from '../diff/tree/identity.ts';
import { displayWildcard, nodeAt, wildcardPointer, type JsonNode, type PathStyle } from '../model/tree.ts';

/**
 * Suggests matching arrays by a key: when changed objects of an array were paired by position (the default), or
 * removed and added, but they carry a member that identifies them - unique, in (almost) every element, mostly the
 * same values in A and B - and pairs disagree on it, or an object is removed and one with the same value added, then
 * elements were inserted, removed or re-ordered, and objects are compared with the wrong partner. Matching by that
 * member fixes it.
 */

export interface KeySuggestion {
  /** the rule's path: `/records`, `/orders/*\/lines` */
  path: string;
  /** `$.records`, `$.orders[*].lines` */
  display: string;
  key: string;
  /** objects compared with the wrong partner (in the samples): pairs whose keys differ, plus removed objects whose
   * key value comes back in an added one */
  mismatched: number;
  /** objects paired by position in all arrays of the path */
  paired: number;
}

/** Arrays per path whose members are examined. */
const ARRAYS_PER_PATH = 20;
const MAX_SUGGESTIONS = 5;

export function suggestArrayKeys(
  diff: TreeDiff,
  rootA: JsonNode | null,
  rootB: JsonNode | null,
  style: PathStyle = 'json',
): KeySuggestion[] {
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
      return a?.type === 'array' && b?.type === 'array' ? [{ a, b, entry }] : [];
    });
    const key = identifyingKey(arrays.map(({ a, b }) => ({ a: a.items, b: b.items })));
    if (key === null) {
      continue;
    }
    let mismatched = 0;
    for (const { a, b, entry } of arrays) {
      const { sample, onlyA, onlyB } = entry;
      for (let i = 0; i < sample.length; i += 2) {
        if (keyValue(a.items[sample[i] as number], key) !== keyValue(b.items[sample[i + 1] as number], key)) {
          mismatched++;
        }
      }
      const added = new Set(onlyB.map((index) => keyValue(b.items[index], key)));
      added.delete(undefined);
      mismatched += onlyA.filter((index) => added.has(keyValue(a.items[index], key))).length;
    }
    if (mismatched > 0) {
      const paired = entries.reduce((sum, entry) => sum + entry.paired, 0);
      suggestions.push({ path, display: displayWildcard(path, style), key, mismatched, paired });
    }
  }
  return suggestions.sort((x, y) => y.paired - x.paired).slice(0, MAX_SUGGESTIONS);
}
