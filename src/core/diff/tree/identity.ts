import { childOf, type JsonNode } from '../../model/tree.ts';

/**
 * Which member identifies the elements of an array - for matching leftovers of a set comparison and for the
 * "match by key" suggestion (`core/analyze/keys.ts`).
 */

/** Elements per list whose members are candidates. */
const CANDIDATE_ELEMENTS = 50;
/** Usual names of identifying members, best first (an `@` of XML attributes ignored); then anything ending in `id`. */
const PREFERRED = ['id', '_id', 'uuid', 'guid', 'key', 'code', 'sku', 'ean', 'isbn', 'name'];

/** A tie-breaker between members that identify the elements equally well. */
function preference(key: string): number {
  const bare = key.replace(/^@/, '').toLowerCase();
  const rank = PREFERRED.indexOf(bare);
  if (rank >= 0) {
    return 0.001 * (PREFERRED.length + 1 - rank);
  }
  return /id$/.test(bare) ? 0.0005 : 0;
}

/** A member's value as a comparable string (scalars only), or undefined. */
export function keyValue(node: JsonNode | undefined, key: string): string | undefined {
  if (node?.type !== 'object') {
    return undefined;
  }
  const value = childOf(node, key);
  return value?.type === 'scalar' && value.kind !== 'null' ? value.value : undefined;
}

/**
 * The member that identifies the elements of the lists: a scalar in at least `presence` of the elements of both
 * sides (90 %), unique on each side, and at least half of B's values also in A. Ties go to the usual names (`id`,
 * `sku`, `@id`).
 */
export function identifyingKey(
  lists: Array<{ a: readonly JsonNode[]; b: readonly JsonNode[] }>,
  presence = 0.9,
): string | null {
  const candidates = new Set<string>();
  for (const { b } of lists) {
    for (const element of b.slice(0, CANDIDATE_ELEMENTS)) {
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
    const score = keyScore(lists, key, presence);
    if (score !== null && (!best || score + preference(key) > best.score)) {
      best = { key, score: score + preference(key) };
    }
  }
  return best?.key ?? null;
}

/** How well `key` identifies the elements (the share of B's values also in A), or null if it doesn't. */
function keyScore(
  lists: Array<{ a: readonly JsonNode[]; b: readonly JsonNode[] }>,
  key: string,
  presence: number,
): number | null {
  let shared = 0;
  let total = 0;
  for (const { a, b } of lists) {
    const valuesA = uniqueValues(a, key, presence);
    const valuesB = uniqueValues(b, key, presence);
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

/** The values of `key` if they are unique and in at least `presence` of the elements, else null. */
function uniqueValues(elements: readonly JsonNode[], key: string, presence: number): Set<string> | null {
  const values = new Set<string>();
  let present = 0;
  for (const element of elements) {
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
  return present >= elements.length * presence && present > 0 ? values : null;
}
