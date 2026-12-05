import type { TaskContext } from '../../model/task.ts';
import { EOL, LineSplitter, type EolCode } from './lines.ts';
import { sniff, SNIFF_BYTES, type TextEncoding } from './read.ts';
import type { LineOffsets } from './source.ts';

/**
 * Index mode (CLAUDE.md, "Index mode"): a large text file is read once, in chunks, and per line only its byte
 * offset, its line ending and a 64-bit hash of its comparison key are kept - about 13 bytes per line instead of the
 * line itself. The diff runs on the hashes; the views read the lines they show back from the file.
 */

export interface LineIndex extends LineOffsets {
  bom: boolean;
  sizeBytes: number;
  eols: Uint8Array;
  /** the hash of each line's key in two 32-bit lanes; `intern` turns them into ids */
  hashLow: Uint32Array;
  hashHigh: Uint32Array;
  /** characters of the longest line */
  longestLine: number;
}

export type IndexResult = { kind: 'text'; index: LineIndex } | { kind: 'binary' };

/** Growable typed arrays: the number of lines is only known at the end. */
class Column<T extends Uint32Array | Uint8Array> {
  length = 0;
  array: T;
  private readonly make: (size: number) => T;

  constructor(array: T, make: (size: number) => T) {
    this.array = array;
    this.make = make;
  }

  push(value: number): void {
    if (this.length === this.array.length) {
      const larger = this.make(Math.max(1024, Math.ceil(this.array.length * 1.5)));
      larger.set(this.array);
      this.array = larger;
    }
    this.array[this.length++] = value;
  }

  /** The values, without the spare capacity (a copy only if there is spare capacity). */
  finish(): T {
    return (this.length === this.array.length ? this.array : this.array.slice(0, this.length)) as T;
  }
}

const BOM_BYTES: Record<TextEncoding, number> = { 'utf-8': 3, 'utf-16le': 2, 'utf-16be': 2, 'windows-1252': 0 };
const UNIT_BYTES: Record<TextEncoding, number> = { 'utf-8': 1, 'utf-16le': 2, 'utf-16be': 2, 'windows-1252': 1 };
const EOL_UNITS: Record<EolCode, number> = { [EOL.NONE]: 0, [EOL.LF]: 1, [EOL.CRLF]: 2, [EOL.CR]: 1 };

/** Bytes of `text` in UTF-8 (the text was decoded strictly, so surrogates come in pairs: 2 + 2 bytes). */
function utf8Bytes(text: string): number {
  let bytes = text.length;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c >= 0x80) {
      bytes += c < 0x800 || (c >= 0xd800 && c <= 0xdfff) ? 1 : 2;
    }
  }
  return bytes;
}

/**
 * A 64-bit hash of a line's key as two 32-bit lanes (FNV-1a and a multiply-xorshift lane, both finalized). Two
 * different keys share a hash with a probability of about n² / 2^65 for n distinct lines - 1 in 2 million for
 * 8 million lines; such a pair would count as equal.
 */
function hashKey(key: string, out: Uint32Array): void {
  let h1 = 0x811c9dc5;
  let h2 = 0x9747b28c ^ key.length;
  for (let i = 0; i < key.length; i++) {
    const c = key.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ c, 0x5bd1e995);
    h2 ^= h2 >>> 13;
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 0x85ebca6b);
  h1 = Math.imul(h1 ^ (h1 >>> 13), 0xc2b2ae35);
  h1 ^= h1 >>> 16;
  h2 = Math.imul(h2 ^ (h2 >>> 16), 0x7feb352d);
  h2 = Math.imul(h2 ^ (h2 >>> 15), 0x846ca68b);
  h2 ^= h2 >>> 16;
  out[0] = h1;
  out[1] = h2;
}

/**
 * Reads a file into a line index: encoding as in `readText` (byte order mark, else strict UTF-8, else
 * windows-1252), lines split the same way, `key(line, eol)` hashed per line. Files with NUL bytes near the start
 * are binary.
 */
export async function indexText(
  blob: Blob,
  key: (line: string, eol: EolCode) => string,
  ctx: TaskContext,
  phase: string,
  chunkSize: number = 1 << 20,
): Promise<IndexResult> {
  if (blob.size >= 2 ** 32) {
    throw new Error('files of 4 GiB or more cannot be indexed');
  }
  const head = new Uint8Array(await blob.slice(0, SNIFF_BYTES).arrayBuffer());
  const sniffed = sniff(head);
  if (sniffed.binary) {
    return { kind: 'binary' };
  }
  const run = (encoding: TextEncoding, bom: boolean, fatal: boolean) =>
    scan(blob, encoding, bom, fatal, key, ctx, phase, chunkSize);
  if (sniffed.encoding) {
    return { kind: 'text', index: await run(sniffed.encoding, true, false) };
  }
  try {
    return { kind: 'text', index: await run('utf-8', false, true) };
  } catch (error) {
    // invalid UTF-8 (a TypeError in fatal mode): windows-1252, as readText does
    if (!(error instanceof TypeError)) {
      throw error;
    }
    return { kind: 'text', index: await run('windows-1252', false, false) };
  }
}

async function scan(
  blob: Blob,
  encoding: TextEncoding,
  bom: boolean,
  fatal: boolean,
  key: (line: string, eol: EolCode) => string,
  ctx: TaskContext,
  phase: string,
  chunkSize: number,
): Promise<LineIndex> {
  const size = blob.size;
  // a first guess of the line count, so the columns rarely grow: 40 bytes per line
  const guess = Math.min(Math.ceil(size / 40) + 16, 1 << 24);
  const offsets = new Column(new Uint32Array(guess + 1), (n) => new Uint32Array(n));
  const eols = new Column(new Uint8Array(guess), (n) => new Uint8Array(n));
  const hashLow = new Column(new Uint32Array(guess), (n) => new Uint32Array(n));
  const hashHigh = new Column(new Uint32Array(guess), (n) => new Uint32Array(n));
  const unit = UNIT_BYTES[encoding];
  const hash = new Uint32Array(2);
  let offset = bom ? BOM_BYTES[encoding] : 0;
  let longestLine = 0;
  offsets.push(offset);

  const splitter = new LineSplitter((line, eol) => {
    const content = encoding === 'utf-8' ? utf8Bytes(line) : line.length * unit;
    offset += content + EOL_UNITS[eol] * unit;
    offsets.push(offset);
    eols.push(eol);
    hashKey(key(line, eol), hash);
    hashLow.push(hash[0] as number);
    hashHigh.push(hash[1] as number);
    longestLine = Math.max(longestLine, line.length);
  });
  // ignoreBOM: false = the decoder removes a BOM itself (the first offset skips it)
  const decoder = new TextDecoder(encoding, { fatal, ignoreBOM: false });
  ctx.progress(phase, 0, size);
  for (let start = 0; start < size; start += chunkSize) {
    const end = Math.min(start + chunkSize, size);
    splitter.push(decoder.decode(await blob.slice(start, end).arrayBuffer(), { stream: true }));
    ctx.progress(phase, end, size);
    await ctx.checkpoint();
  }
  splitter.push(decoder.decode());
  splitter.end();
  if (offset !== size) {
    // the byte count must come out exactly, or every line read back would be shifted
    throw new Error(`the line index of a ${encoding} file is out of step (${offset} of ${size} bytes)`);
  }
  return {
    encoding,
    bom,
    sizeBytes: size,
    offsets: offsets.finish(),
    eols: eols.finish(),
    hashLow: hashLow.finish(),
    hashHigh: hashHigh.finish(),
    longestLine,
  };
}

/**
 * Turns the line hashes of both files into ids for the sequence diff: equal hash, equal id. An open-addressing
 * table over both files' hashes (8 bytes per slot, at most 70 % full); a line's id is its slot. The ids overwrite
 * the low hash lane in place (no second array per file), and the high lane is dropped.
 *
 * Returns the ids per file and `idCount` (all ids are below it).
 */
export async function internHashes(
  a: LineIndex,
  b: LineIndex,
  ctx: TaskContext,
): Promise<{ idsA: Int32Array; idsB: Int32Array; idCount: number }> {
  const total = a.hashLow.length + b.hashLow.length;
  const capacity = Math.max(16, Math.ceil(total / 0.7));
  const low = new Uint32Array(capacity);
  const high = new Uint32Array(capacity);
  // a slot is empty while both lanes are 0; a real (0, 0) hash is stored as (0, 1)
  let done = 0;
  const intern = async (index: LineIndex): Promise<Int32Array> => {
    const ids = new Int32Array(index.hashLow.buffer, index.hashLow.byteOffset, index.hashLow.length);
    for (let i = 0; i < ids.length; i++) {
      const lo = index.hashLow[i] as number;
      let hi = index.hashHigh[i] as number;
      if (lo === 0 && hi === 0) {
        hi = 1;
      }
      let slot = hi % capacity;
      for (;;) {
        const slotLow = low[slot] as number;
        const slotHigh = high[slot] as number;
        if (slotLow === 0 && slotHigh === 0) {
          low[slot] = lo;
          high[slot] = hi;
          break;
        }
        if (slotLow === lo && slotHigh === hi) {
          break;
        }
        slot = slot + 1 === capacity ? 0 : slot + 1;
      }
      // the same buffer: lane i is read above, before its id replaces it
      ids[i] = slot;
      if ((++done & 0xffff) === 0) {
        ctx.progress('index', done, total);
        await ctx.checkpoint();
      }
    }
    index.hashHigh = new Uint32Array(0);
    return ids;
  };
  ctx.progress('index', 0, total);
  const idsA = await intern(a);
  const idsB = await intern(b);
  ctx.progress('index', total, total);
  return { idsA, idsB, idCount: capacity };
}
