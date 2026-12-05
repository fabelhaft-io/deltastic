/**
 * The key two lines are compared by (`normalizeLine`), and its 64-bit hash for the index mode - for very long
 * lines also computed piece by piece (`LongLineKey`), so a line is never joined into one string.
 */

/**
 * - `exact`: whitespace counts
 * - `trailing`: whitespace at the end of a line is ignored
 * - `all`: all whitespace is ignored (`a b` = `ab`)
 */
export type WhitespaceMode = 'exact' | 'trailing' | 'all';

/** What decides whether two lines are equal (the options of the text diff). */
export interface LineKeyOptions {
  whitespace: WhitespaceMode;
  ignoreCase: boolean;
  /** CRLF / LF / CR and a missing final newline are not a difference (the summary still reports them) */
  ignoreLineEndings: boolean;
}

/** The key two lines are compared by, after applying the options. */
export function normalizeLine(line: string, eol: number, options: LineKeyOptions): string {
  let key = line;
  if (options.whitespace === 'all') {
    key = key.replace(/\s+/gu, '');
  } else if (options.whitespace === 'trailing') {
    key = key.replace(/\s+$/u, '');
  }
  if (options.ignoreCase) {
    key = key.toLowerCase();
  }
  if (!options.ignoreLineEndings) {
    key += `\u0000${eol}`;
  }
  return key;
}

/** Whether a UTF-16 code unit is whitespace as `\s` in a regular expression sees it. */
export function isSpace(c: number): boolean {
  if (c <= 0x20) {
    return c === 0x20 || (c >= 0x09 && c <= 0x0d);
  }
  if (c < 0xa0) {
    return false;
  }
  return (
    c === 0xa0 ||
    c === 0x1680 ||
    (c >= 0x2000 && c <= 0x200a) ||
    c === 0x2028 ||
    c === 0x2029 ||
    c === 0x202f ||
    c === 0x205f ||
    c === 0x3000 ||
    c === 0xfeff
  );
}

/**
 * A 64-bit hash of a key as two 32-bit lanes (FNV-1a and a multiply-xorshift lane, both finalized with the
 * length), fed in pieces: the same text gives the same hash however it is cut. Two different keys share a hash
 * with a probability of about n² / 2^65 for n distinct lines - 1 in 2 million for 8 million lines; such a pair
 * would count as equal.
 */
export class KeyHash {
  h1 = 0x811c9dc5;
  h2 = 0x9747b28c;
  length = 0;

  /** Adds `text[from, to)` to the key. */
  add(text: string, from: number = 0, to: number = text.length): void {
    let h1 = this.h1;
    let h2 = this.h2;
    for (let i = from; i < to; i++) {
      const c = text.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 0x01000193);
      h2 = Math.imul(h2 ^ c, 0x5bd1e995);
      h2 ^= h2 >>> 13;
    }
    this.h1 = h1;
    this.h2 = h2;
    this.length += to - from;
  }

  /** The state of `other` (to go back to a point of the key, see `LongLineKey`). */
  copy(other: KeyHash): void {
    this.h1 = other.h1;
    this.h2 = other.h2;
    this.length = other.length;
  }

  /** Back to the empty key. */
  reset(): void {
    this.h1 = 0x811c9dc5;
    this.h2 = 0x9747b28c;
    this.length = 0;
  }

  /** Writes the hash of everything added into `out` (two lanes) and starts over. */
  finish(out: Uint32Array): void {
    let h1 = this.h1 ^ this.length;
    let h2 = this.h2 ^ this.length;
    h1 = Math.imul(h1 ^ (h1 >>> 16), 0x85ebca6b);
    h1 = Math.imul(h1 ^ (h1 >>> 13), 0xc2b2ae35);
    h1 ^= h1 >>> 16;
    h2 = Math.imul(h2 ^ (h2 >>> 16), 0x7feb352d);
    h2 = Math.imul(h2 ^ (h2 >>> 15), 0x846ca68b);
    h2 ^= h2 >>> 16;
    out[0] = h1;
    out[1] = h2;
    this.reset();
  }
}

/** The hash of `normalizeLine(line, eol, options)` into `out`. */
export function hashLine(line: string, eol: number, options: LineKeyOptions, hash: KeyHash, out: Uint32Array): void {
  hash.add(normalizeLine(line, eol, options));
  hash.finish(out);
}

/**
 * Lower-casing is cut only before these characters: ASCII that is neither a letter nor "case-ignorable"
 * (`'` `.` `:` `^` `` ` ``) ends the context of the one context-dependent rule (Greek final sigma), so lower-casing
 * the pieces gives the same text as lower-casing the whole line.
 */
function isCaseBoundary(c: number): boolean {
  if (c >= 0x80 || (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a)) {
    return false;
  }
  return c !== 0x27 && c !== 0x2e && c !== 0x3a && c !== 0x5e && c !== 0x60;
}

/** Characters lower-cased at once at most when a line has no case boundary (see `LongLineKey`). */
const CASE_RUN_CHARS = 1 << 20;

/**
 * The hash of a very long line's key, fed piece by piece - the same as `hashLine` on the whole line: whitespace
 * removed per piece (`all`), trailing whitespace dropped by going back to the hash state after the last other
 * character (`trailing`), lower-cased in runs that end before a case boundary. The one difference: a run of more
 * than `CASE_RUN_CHARS` characters without any boundary (only letters and a few punctuation marks) is cut every
 * `CASE_RUN_CHARS` characters, so a final sigma right at such a cut may come out as a plain sigma. The cuts depend
 * only on the text, not on how it arrives, so equal lines still get equal hashes.
 */
export class LongLineKey {
  private readonly options: LineKeyOptions;
  private readonly hash: KeyHash;
  private readonly caseRun: number;
  /** `trailing`: the hash up to the last non-whitespace character */
  private readonly committed = new KeyHash();
  /** `ignoreCase`: text from the last cut on, not yet lower-cased (starts with a boundary or at a cut) */
  private carry = '';

  constructor(options: LineKeyOptions, hash: KeyHash, caseRun: number = CASE_RUN_CHARS) {
    this.options = options;
    this.hash = hash;
    this.caseRun = caseRun;
  }

  push(piece: string): void {
    const text = this.options.whitespace === 'all' ? piece.replace(/\s+/gu, '') : piece;
    if (this.options.ignoreCase) {
      this.lowerCase(this.carry + text);
    } else {
      this.add(text);
    }
  }

  /** Finishes the line: its hash goes into `out`. */
  end(eol: number, out: Uint32Array): void {
    if (this.options.ignoreCase) {
      this.add(this.carry.toLowerCase());
      this.carry = '';
    }
    if (this.options.whitespace === 'trailing') {
      this.hash.copy(this.committed);
      this.committed.reset();
    }
    if (!this.options.ignoreLineEndings) {
      this.hash.add(`\u0000${eol}`);
    }
    this.hash.finish(out);
  }

  /** Lower-cases and adds `text` up to its last case boundary (or in runs of `caseRun`); keeps the rest. */
  private lowerCase(text: string): void {
    let position = 0;
    for (;;) {
      // the last boundary within the next run: everything before it can be lower-cased at once
      let cut = Math.min(text.length - 1, position + this.caseRun);
      while (cut > position && !isCaseBoundary(text.charCodeAt(cut))) {
        cut--;
      }
      if (cut <= position) {
        if (text.length - position <= this.caseRun) {
          break;
        }
        // a long run without a boundary: cut it (between the halves of a surrogate pair never)
        cut = position + this.caseRun;
        const c = text.charCodeAt(cut - 1);
        if (c >= 0xd800 && c <= 0xdbff) {
          cut--;
        }
      }
      this.add(text.slice(position, cut).toLowerCase());
      position = cut;
    }
    this.carry = text.slice(position);
  }

  private add(text: string): void {
    if (this.options.whitespace !== 'trailing') {
      this.hash.add(text);
      return;
    }
    let last = text.length - 1;
    while (last >= 0 && isSpace(text.charCodeAt(last))) {
      last--;
    }
    if (last >= 0) {
      this.hash.add(text, 0, last + 1);
      this.committed.copy(this.hash);
      this.hash.add(text, last + 1);
    } else {
      this.hash.add(text);
    }
  }
}
