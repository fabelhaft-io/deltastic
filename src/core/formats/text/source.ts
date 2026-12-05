import type { TaskContext } from '../../model/task.ts';
import { LineSplitter } from './lines.ts';
import type { TextEncoding } from './read.ts';

/**
 * The lines of one side of a text comparison: in memory (`MemoryLines`), or read back from the file through its
 * line index (`IndexedLines`, index mode for large files). Views ask for single lines (a page of rows, a change);
 * search reads them all, in chunks.
 */
export interface LineSource {
  readonly length: number;
  /** line `index` (0-based); `''` past the end */
  line(index: number): Promise<string>;
  /** lines `[from, to)`, clipped to the file */
  lines(from: number, to: number): Promise<readonly string[]>;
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

  async *chunks(): AsyncIterable<{ from: number; lines: readonly string[] }> {
    yield { from: 0, lines: this.array };
  }
}

/** Lines read per block when one line is asked for (the view asks for its neighbours next). */
const BLOCK = 256;
/** Blocks kept: ~16k lines around what was shown last. */
const CACHED_BLOCKS = 64;
/** Bytes read at once by `chunks` (at least one line). */
const CHUNK_BYTES = 4 * 1024 * 1024;

/** Where the lines of a file are: what the index mode keeps instead of the text. */
export interface LineOffsets {
  encoding: TextEncoding;
  /** byte offset of every line's start, and the end of the last line: `lines + 1` entries */
  offsets: Uint32Array;
}

/**
 * Lines read from the file on demand (`blob.slice`), by their byte offsets: only blocks of lines near what was
 * asked for last are kept.
 */
export class IndexedLines implements LineSource {
  private readonly cache = new Map<number, Promise<string[]>>();
  private readonly blob: Blob;
  private readonly index: LineOffsets;

  constructor(blob: Blob, index: LineOffsets) {
    this.blob = blob;
    this.index = index;
  }

  get length(): number {
    return this.index.offsets.length - 1;
  }

  async line(index: number): Promise<string> {
    if (index < 0 || index >= this.length) {
      return '';
    }
    const block = Math.floor(index / BLOCK);
    return (await this.block(block))[index - block * BLOCK] ?? '';
  }

  async lines(from: number, to: number): Promise<readonly string[]> {
    const start = Math.max(0, from);
    const end = Math.min(this.length, to);
    if (end - start > 2 * BLOCK) {
      // a run of lines (pairing reads the changed blocks): one read, not cached
      return this.read(start, end);
    }
    const result: string[] = [];
    for (let block = Math.floor(start / BLOCK); block * BLOCK < end; block++) {
      const lines = await this.block(block);
      const offset = block * BLOCK;
      for (let i = Math.max(start, offset); i < Math.min(end, offset + BLOCK); i++) {
        result.push(lines[i - offset] ?? '');
      }
    }
    return result;
  }

  /** The lines of block `block` (`BLOCK` lines), from the cache or read. */
  private block(block: number): Promise<string[]> {
    let lines = this.cache.get(block);
    if (lines) {
      // most recently used last
      this.cache.delete(block);
    } else {
      lines = this.read(block * BLOCK, Math.min(this.length, (block + 1) * BLOCK));
      if (this.cache.size >= CACHED_BLOCKS) {
        this.cache.delete(this.cache.keys().next().value as number);
      }
    }
    this.cache.set(block, lines);
    return lines;
  }

  async *chunks(ctx: TaskContext): AsyncIterable<{ from: number; lines: readonly string[] }> {
    const { offsets } = this.index;
    let from = 0;
    while (from < this.length) {
      // as many lines as fit into CHUNK_BYTES, at least one
      let to = from + 1;
      let low = to;
      let high = this.length;
      while (low < high) {
        const mid = Math.ceil((low + high) / 2);
        if ((offsets[mid] as number) - (offsets[from] as number) <= CHUNK_BYTES) {
          low = mid;
        } else {
          high = mid - 1;
        }
      }
      to = Math.max(to, low);
      yield { from, lines: await this.read(from, to) };
      from = to;
      await ctx.checkpoint();
    }
  }

  /** Lines `[from, to)`: their bytes decoded and split again - exactly the lines the index found. */
  private async read(from: number, to: number): Promise<string[]> {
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
}
