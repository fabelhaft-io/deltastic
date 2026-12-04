import type { WordPart } from '../../core/diff/text/words.ts';

export interface SearchTerm {
  query: string;
  caseSensitive: boolean;
}

export interface Piece {
  text: string;
  /** changed word (word diff) */
  changed: boolean;
  /** inside a search hit */
  hit: boolean;
}

/** Start offsets of `term` in `text` (non-overlapping), the same matching as the worker's search. */
export function findAll(text: string, term: SearchTerm): number[] {
  const { query, caseSensitive } = term;
  if (query === '') {
    return [];
  }
  // toLowerCase can change the length of some characters (e.g. 'İ'); offsets are then only approximate
  const haystack = caseSensitive ? text : text.toLowerCase();
  const needle = caseSensitive ? query : query.toLowerCase();
  const starts: number[] = [];
  for (let at = haystack.indexOf(needle); at >= 0; at = haystack.indexOf(needle, at + needle.length)) {
    starts.push(at);
  }
  return starts;
}

/**
 * Splits a line - plain or as word-diff parts - into pieces at word-diff and search-hit boundaries, so both can be
 * marked. Hits may span several word parts.
 */
export function pieces(line: string | WordPart[], term: SearchTerm | null): Piece[] {
  const parts: WordPart[] = typeof line === 'string' ? [{ text: line, changed: false }] : line;
  const text = parts.map((part) => part.text).join('');
  const starts = term ? findAll(text, term) : [];
  if (starts.length === 0) {
    return parts.map((part) => ({ ...part, hit: false }));
  }
  const length = term?.query.length ?? 0;
  // hit boundaries as sorted cut points: [start0, end0, start1, end1, ...]
  const cuts = starts.flatMap((start) => [start, Math.min(text.length, start + length)]);
  const result: Piece[] = [];
  let position = 0;
  let cut = 0;
  for (const part of parts) {
    const end = position + part.text.length;
    let from = position;
    while (from < end) {
      while (cut < cuts.length && (cuts[cut] as number) <= from) {
        cut++;
      }
      // an odd number of passed cut points = inside a hit
      const hit = cut % 2 === 1;
      const to = Math.min(end, cut < cuts.length ? (cuts[cut] as number) : end);
      result.push({ text: text.slice(from, to), changed: part.changed, hit });
      from = to;
    }
    position = end;
  }
  return result;
}
