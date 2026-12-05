import type { TaskContext } from '../../model/task.ts';
import { EOL, LineSplitter } from './lines.ts';
import type { TextEncoding } from './read.ts';

/**
 * The lines of one side of a text comparison: in memory (`MemoryLines`), or read back from the file through its
 * line index (`IndexedLines`, index mode for large files). Views ask for single lines (a page of rows, a change);
 * search reads them all, in chunks.
 */
export interface LineSource {
  readonly length: number;
  /** line `index` (0-based); `''` past the end. Index mode: a very long line only up to `READ_LIMITS.lineBytes`. */
  line(index: number): Promise<string>;
  /**
   * Lines `[from, to)`, clipped to the file - and to what one read covers (index mode: `READ_LIMITS.readBytes`, at
   * least one line): callers ask again from `from + result.length` for the rest.
   */
  lines(from: number, to: number): Promise<readonly string[]>;
  /**
   * Characters at the end of line `index` that `line` leaves out (index mode: a line longer than
   * `READ_LIMITS.lineBytes`), estimated from its bytes - exact for ASCII, windows-1252 and UTF-16 without surrogate
   * pairs, else at most this many. 0 for a complete line.
   */
  unread(index: number): number;
  /** every line in order, in chunks */
  chunks(ctx: TaskContext): AsyncIterable<{ from: number; lines: readonly string[] }>;
}

export class MemoryLines implements LineSource {
  readonly array: string[];

  constructor(array: string[]) {
    this.array = array;
  }

  get length(): number {
    return this.array.length;
  }

  line(index: number): Promise<string> {
    return Promise.resolve(this.array[index] ?? '');
  }

  lines(from: number, to: number): Promise<readonly string[]> {
    return Promise.resolve(this.array.slice(Math.max(0, from), to));
  }

  unread(): number {
    return 0;
  }

  async *chunks(): AsyncIterable<{ from: number; lines: readonly string[] }> {
    yield { from: 0, lines: this.array };
  }
}

/** Lines per block at most, read when one line is asked for (the view asks for its neighbours next). */
const BLOCK = 256;
/** Blocks kept at most... */
const CACHED_BLOCKS = 64;
/** ...and bytes of blocks kept at most. */
const CACHE_BYTES = 32 * 1024 * 1024;

/**
 * How much `IndexedLines` reads back at once. A line is read back up to `lineBytes` (the rest of a very long line
 * stays in the file, see `LineSource.unread`); a block, a run (`lines`) or a chunk (`chunks`) spans at most
 * `readBytes` - at least one line.
 */
export interface ReadLimits {
  lineBytes: number;
  readBytes: number;
}

/**
 * 1 MiB per line: at least 349,000 characters in any encoding (UTF-8: at most 3 bytes per UTF-16 unit), more than the
 * detail panel shows (`DETAIL_MAX_CHARS`). 4 MiB per read.
 */
export const READ_LIMITS: ReadLimits = { lineBytes: 1024 * 1024, readBytes: 4 * 1024 * 1024 };

/** Where the lines of a file are: what the index mode keeps instead of the text. */
export interface LineOffsets {
  encoding: TextEncoding;
  /** byte offset of every line's start, and the end of the last line: `lines + 1` entries */
  offsets: Uint32Array;
  /** line ending per line, see `EOL` */
  eols: Uint8Array;
}

const EOL_UNITS: Record<number, number> = { [EOL.NONE]: 0, [EOL.LF]: 1, [EOL.CRLF]: 2, [EOL.CR]: 1 };

/**
 * Lines read from the file on demand (`blob.slice`), by their byte offsets: only blocks of lines near what was
 * asked for last are kept. Every read is bounded (`ReadLimits`): a block holds at most `BLOCK` lines and at most
 * `readBytes`, so the blocks of a file with very long lines are shorter, and a line longer than `lineBytes` is read
 * back only up to there.
 */
export class IndexedLines implements LineSource {
  /** blocks by their first line; a block is never larger than `limits.readBytes` */
  private readonly cache = new Map<number, { lines: Promise<string[]>; bytes: number }>();
  private cachedBytes = 0;
  private readonly blob: Blob;
  private readonly index: LineOffsets;
  private readonly limits: ReadLimits;
  /** bytes per code unit: 2 for UTF-16 */
  private readonly unit: number;

  constructor(blob: Blob, index: LineOffsets, limits: ReadLimits = READ_LIMITS) {
    this.blob = blob;
    this.index = index;
    this.limits = limits;
    this.unit = index.encoding === 'utf-16le' || index.encoding === 'utf-16be' ? 2 : 1;
  }

  get length(): number {
    return this.index.offsets.length - 1;
  }

  async line(index: number): Promise<string> {
    if (index < 0 || index >= this.length) {
      return '';
    }
    const start = this.blockStart(index);
    return (await this.block(start))[index - start] ?? '';
  }

  async lines(from: number, to: number): Promise<readonly string[]> {
    const start = Math.max(0, from);
    const end = this.extent(start, Math.min(this.length, to), this.limits.readBytes);
    if (end - start > 2 * BLOCK) {
      // a run of lines (pairing reads the changed blocks): one read, not cached
      return this.read(start, end);
    }
    const result: string[] = [];
    for (let line = start; line < end;) {
      const blockStart = this.blockStart(line);
      const lines = await this.block(blockStart);
      for (let i = line - blockStart; i < lines.length && line < end; i++, line++) {
        result.push(lines[i] ?? '');
      }
    }
    return result;
  }

  unread(index: number): number {
    const content = this.contentBytes(index);
    return content > this.limits.lineBytes ? Math.ceil((content - this.limits.lineBytes) / this.unit) : 0;
  }

  async *chunks(ctx: TaskContext): AsyncIterable<{ from: number; lines: readonly string[] }> {
    for (let from = 0; from < this.length;) {
      const to = this.extent(from, this.length, this.limits.readBytes);
      yield { from, lines: await this.read(from, to) };
      from = to;
      await ctx.checkpoint();
    }
  }

  /** Bytes of line `index` without its line ending. */
  private contentBytes(index: number): number {
    const { offsets, eols } = this.index;
    if (index < 0 || index >= this.length) {
      return 0;
    }
    const bytes = (offsets[index + 1] as number) - (offsets[index] as number);
    return bytes - (EOL_UNITS[eols[index] as number] ?? 0) * this.unit;
  }

  /** Bytes read for line `index`: all of it, or `lineBytes` of a longer line. */
  private cost(index: number): number {
    const { offsets } = this.index;
    const bytes = (offsets[index + 1] as number) - (offsets[index] as number);
    return this.contentBytes(index) > this.limits.lineBytes ? this.limits.lineBytes : bytes;
  }

  /** The end of the lines from `from` (before `limit`) that are read with at most `maxBytes` - at least one line. */
  private extent(from: number, limit: number, maxBytes: number): number {
    if (from >= limit) {
      return from;
    }
    let bytes = this.cost(from);
    let end = from + 1;
    while (end < limit) {
      const next = this.cost(end);
      if (bytes + next > maxBytes) {
        break;
      }
      bytes += next;
      end++;
    }
    return end;
  }

  /**
   * The first line of the block holding line `index`: the `BLOCK` lines around it, cut into blocks of at most
   * `readBytes` from their first line on (the same cut every time).
   */
  private blockStart(index: number): number {
    const { offsets } = this.index;
    let start = index - (index % BLOCK);
    const limit = Math.min(this.length, start + BLOCK);
    if ((offsets[limit] as number) - (offsets[start] as number) <= this.limits.lineBytes) {
      // no line of these is long, and all fit into one read
      return start;
    }
    for (;;) {
      const end = this.extent(start, limit, this.limits.readBytes);
      if (index < end) {
        return start;
      }
      start = end;
    }
  }

  /** The lines of the block starting at line `start`, from the cache or read. */
  private block(start: number): Promise<string[]> {
    const cached = this.cache.get(start);
    if (cached) {
      // most recently used last
      this.cache.delete(start);
      this.cache.set(start, cached);
      return cached.lines;
    }
    const limit = Math.min(this.length, start - (start % BLOCK) + BLOCK);
    const end = this.extent(start, limit, this.limits.readBytes);
    const bytes = (this.index.offsets[end] as number) - (this.index.offsets[start] as number);
    const entry = { lines: this.read(start, end), bytes: Math.min(bytes, this.limits.readBytes) };
    while (this.cache.size > 0 && (this.cache.size >= CACHED_BLOCKS || this.cachedBytes + entry.bytes > CACHE_BYTES)) {
      this.evict(this.cache.keys().next().value as number);
    }
    this.cache.set(start, entry);
    this.cachedBytes += entry.bytes;
    // a failed read is not kept: the next request tries again
    entry.lines.catch(() => {
      if (this.cache.get(start) === entry) {
        this.evict(start);
      }
    });
    return entry.lines;
  }

  private evict(start: number): void {
    const entry = this.cache.get(start);
    if (entry) {
      this.cache.delete(start);
      this.cachedBytes -= entry.bytes;
    }
  }

  /**
   * Lines `[from, to)`: their bytes decoded and split again - exactly the lines the index found. A line longer than
   * `lineBytes` is read alone, only up to there.
   */
  private async read(from: number, to: number): Promise<string[]> {
    const result: string[] = [];
    for (let start = from; start < to;) {
      if (this.contentBytes(start) > this.limits.lineBytes) {
        result.push(await this.readStart(start));
        start++;
        continue;
      }
      let end = start + 1;
      while (end < to && this.contentBytes(end) <= this.limits.lineBytes) {
        end++;
      }
      for (const line of await this.readLines(start, end)) {
        result.push(line);
      }
      start = end;
    }
    return result;
  }

  /** Lines `[from, to)` in one read. */
  private async readLines(from: number, to: number): Promise<string[]> {
    const { offsets, encoding } = this.index;
    const bytes = await this.blob.slice(offsets[from], offsets[to]).arrayBuffer();
    // ignoreBOM: a U+FEFF at the start of a line is text (the file's BOM is before the first offset)
    const splitter = new LineSplitter();
    splitter.push(new TextDecoder(encoding, { ignoreBOM: true }).decode(bytes));
    const { lines } = splitter.end();
    while (lines.length < to - from) {
      lines.push('');
    }
    return lines;
  }

  /** The first `lineBytes` of a long line, cut after its last whole character. */
  private async readStart(index: number): Promise<string> {
    const { offsets, encoding } = this.index;
    const start = offsets[index] as number;
    const bytes = new Uint8Array(await this.blob.slice(start, start + this.limits.lineBytes).arrayBuffer());
    return new TextDecoder(encoding, { ignoreBOM: true }).decode(bytes.subarray(0, wholeCharacters(bytes, encoding)));
  }
}

/** How many of `bytes` (cut off somewhere in a text) form whole characters: a split last character is left out. */
export function wholeCharacters(bytes: Uint8Array, encoding: TextEncoding): number {
  const length = bytes.length;
  if (encoding === 'windows-1252') {
    return length;
  }
  if (encoding === 'utf-8') {
    // back to the lead byte of the last character; keep it only if all its bytes are there
    let lead = length - 1;
    while (lead > 0 && lead > length - 4 && ((bytes[lead] as number) & 0xc0) === 0x80) {
      lead--;
    }
    const byte = bytes[lead] ?? 0;
    const size = byte >= 0xf0 ? 4 : byte >= 0xe0 ? 3 : byte >= 0xc0 ? 2 : 1;
    return lead + size > length ? lead : length;
  }
  // UTF-16: whole code units, and not the first half of a surrogate pair
  const units = length - (length % 2);
  if (units === 0) {
    return 0;
  }
  const high = encoding === 'utf-16le' ? (bytes[units - 1] as number) : (bytes[units - 2] as number);
  return high >= 0xd8 && high <= 0xdb ? units - 2 : units;
}
