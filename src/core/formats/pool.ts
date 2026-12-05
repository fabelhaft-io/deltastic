/**
 * Keys and short values shared while a tree is built (JSON and XML parsers), and never as views into the input.
 *
 * - Records repeat the same keys thousands of times, and short values (codes, flags, categories) often too: each
 *   distinct one is kept once.
 * - A string read from the input is a slice of the chunk it came from, and V8 keeps slices (and concatenations) of
 *   13+ characters as views into their parent: one key or long number would keep a whole chunk of the file alive.
 *   Shared and long strings are flat copies.
 *
 * Measured on a 264 MB file of 50k records (CLAUDE.md, "Tree, real data"): heap after parsing -28 %, process memory
 * -44 %, parsing ~25 % slower.
 */
export class StringPool {
  private readonly keys = new Map<string, string>();
  private readonly values = new Map<string, string>();

  /** An object key (every distinct key is kept). */
  key(text: string): string {
    let shared = this.keys.get(text);
    if (shared === undefined) {
      shared = flatCopy(text);
      this.keys.set(shared, shared);
    }
    return shared;
  }

  /**
   * A scalar's canonical value. `fresh`: the caller built it as a new string (e.g. `JSON.stringify`), so a long one
   * needs no copy.
   */
  value(text: string, fresh: boolean): string {
    if (text.length > VALUE_MAX) {
      return fresh ? text : flatCopy(text);
    }
    const shared = this.values.get(text);
    if (shared !== undefined) {
      return shared;
    }
    const value = fresh || text.length < SLICE_MIN ? text : flatCopy(text);
    if (this.values.size < VALUE_COUNT) {
      this.values.set(value, value);
    }
    return value;
  }
}

/** V8 keeps substrings and concatenations of at least this length as views into other strings. */
const SLICE_MIN = 13;
/** values up to this length are shared */
const VALUE_MAX = 32;
/** at most this many distinct shared values, so files of unique values don't grow a huge map */
const VALUE_COUNT = 200_000;

/** A flat copy of a string, never a view into another one: a JSON round trip is the one portable way to force it. */
export function flatCopy(text: string): string {
  return JSON.parse(JSON.stringify(text)) as string;
}
