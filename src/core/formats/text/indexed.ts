import type { TaskContext } from '../../model/task.ts';
import { hashLine, KeyHash, LongLineKey, type LineKeyOptions } from './key.ts';
import { LineSplitter } from './lines.ts';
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

/** Lines up to this many characters are joined and hashed as one string; longer ones are hashed in pieces. */
export const LONG_LINE_CHARS = 1 << 20;

/**
 * Finds where lines end in the raw bytes of a file, chunk by chunk: after `\n`, `\r\n` and `\r` - the same breaks the
 * `LineSplitter` finds in the decoded text, since a CR or LF byte (UTF-16: code unit) never is part of another
 * character, and a decoder that replaces invalid bytes with U+FFFD never swallows one. So the offsets are those of
 * the file even where the decoded text has a different length (U+FFFD for an invalid byte, an odd final byte of
 * UTF-16).
 */
class ByteLineEnds {
  /** absolute position of the next byte */
  private position: number;
  /** 2 for UTF-16 */
  private readonly unit: number;
  private readonly bigEndian: boolean;
  private readonly onEnd: (offset: number) => void;
  /** the previous code unit was `\r`: where it ends - the line ends there unless `\n` follows; else -1 */
  private crEnd = -1;
  /** UTF-16: the first byte of a code unit split between two chunks, or -1 */
  private half = -1;

  constructor(encoding: TextEncoding, start: number, onEnd: (offset: number) => void) {
    this.unit = encoding === 'utf-16le' || encoding === 'utf-16be' ? 2 : 1;
    this.bigEndian = encoding === 'utf-16be';
    this.position = start;
    this.onEnd = onEnd;
  }

  push(bytes: Uint8Array): void {
    if (this.unit === 1) {
      this.pushBytes(bytes);
    } else {
      this.pushUnits(bytes);
    }
    this.position += bytes.length;
  }

  /** Finishes the file: a `\r` at its very end ends a line. */
  end(): void {
    if (this.crEnd >= 0) {
      this.onEnd(this.crEnd);
      this.crEnd = -1;
    }
  }

  /** One byte per unit (UTF-8, windows-1252): the breaks are found with `indexOf`, which is fast. */
  private pushBytes(bytes: Uint8Array): void {
    const base = this.position;
    let i = 0;
    if (this.crEnd >= 0 && bytes.length > 0) {
      if (bytes[0] === 10) {
        this.onEnd(base + 1);
        i = 1;
      } else {
        this.onEnd(this.crEnd);
      }
      this.crEnd = -1;
    }
    let lf = bytes.indexOf(10, i);
    let cr = bytes.indexOf(13, i);
    while (lf >= 0 || cr >= 0) {
      if (cr < 0 || (lf >= 0 && lf < cr)) {
        this.onEnd(base + lf + 1);
        lf = bytes.indexOf(10, lf + 1);
        continue;
      }
      if (cr + 1 === bytes.length) {
        this.crEnd = base + cr + 1;
        return;
      }
      if (lf === cr + 1) {
        this.onEnd(base + lf + 1);
        lf = bytes.indexOf(10, lf + 1);
      } else {
        this.onEnd(base + cr + 1);
      }
      cr = bytes.indexOf(13, cr + 1);
    }
  }

  /** UTF-16: code units of two bytes, starting at even positions of the file. */
  private pushUnits(bytes: Uint8Array): void {
    let i = 0;
    // a unit split between the previous chunk and this one
    if (this.half >= 0 && bytes.length > 0) {
      this.unitAt(this.position + 1, this.half, bytes[0] as number);
      this.half = -1;
      i = 1;
    }
    for (; i + 1 < bytes.length; i += 2) {
      this.unitAt(this.position + i + 2, bytes[i] as number, bytes[i + 1] as number);
    }
    if (i < bytes.length) {
      this.half = bytes[i] as number;
    }
  }

  /** A UTF-16 code unit of bytes `first`, `second` that ends at offset `end`. */
  private unitAt(end: number, first: number, second: number): void {
    const unit = this.bigEndian ? (first << 8) | second : (second << 8) | first;
    if (this.crEnd >= 0) {
      const crEnd = this.crEnd;
      this.crEnd = -1;
      if (unit === 10) {
        this.onEnd(end);
        return;
      }
      this.onEnd(crEnd);
    }
    if (unit === 10) {
      this.onEnd(end);
    } else if (unit === 13) {
      this.crEnd = end;
    }
  }
}

/**
 * Reads a file into a line index: encoding as in `readText` (byte order mark, else strict UTF-8, else
 * windows-1252), lines split the same way, the key of each line (`normalizeLine` with `options`) hashed. Files with
 * NUL bytes near the start are binary. Lines longer than `longLine` characters are hashed piece by piece and never
 * joined into one string.
 */
export async function indexText(
  blob: Blob,
  options: LineKeyOptions,
  ctx: TaskContext,
  phase: string,
  chunkSize: number = 1 << 20,
  longLine: number = LONG_LINE_CHARS,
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
    scan(blob, encoding, bom, fatal, options, ctx, phase, chunkSize, longLine);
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
  options: LineKeyOptions,
  ctx: TaskContext,
  phase: string,
  chunkSize: number,
  longLine: number,
): Promise<LineIndex> {
  const size = blob.size;
  // a first guess of the line count, so the columns rarely grow: 40 bytes per line
  const guess = Math.min(Math.ceil(size / 40) + 16, 1 << 24);
  const offsets = new Column(new Uint32Array(guess + 1), (n) => new Uint32Array(n));
  const eols = new Column(new Uint8Array(guess), (n) => new Uint8Array(n));
  const hashLow = new Column(new Uint32Array(guess), (n) => new Uint32Array(n));
  const hashHigh = new Column(new Uint32Array(guess), (n) => new Uint32Array(n));
  const hash = new KeyHash();
  const out = new Uint32Array(2);
  const long = new LongLineKey(options, hash);
  let longChars = 0;
  let longestLine = 0;

  // the offsets come from the raw bytes, everything else from the decoded lines
  const start = bom ? BOM_BYTES[encoding] : 0;
  offsets.push(start);
  const ends = new ByteLineEnds(encoding, start, (offset) => offsets.push(offset));
  const splitter = new LineSplitter(
    (line, eol, pieced) => {
      let length = line.length;
      if (pieced) {
        long.push(line);
        long.end(eol, out);
        length += longChars;
        longChars = 0;
      } else {
        hashLine(line, eol, options, hash, out);
      }
      eols.push(eol);
      hashLow.push(out[0] as number);
      hashHigh.push(out[1] as number);
      longestLine = Math.max(longestLine, length);
    },
    {
      chars: longLine,
      onPiece: (piece) => {
        long.push(piece);
        longChars += piece.length;
      },
    },
  );
  // ignoreBOM: false = the decoder removes a BOM itself (the first offset skips it)
  const decoder = new TextDecoder(encoding, { fatal, ignoreBOM: false });
  ctx.progress(phase, 0, size);
  for (let from = 0; from < size; from += chunkSize) {
    const to = Math.min(from + chunkSize, size);
    const bytes = new Uint8Array(await blob.slice(from, to).arrayBuffer());
    // the byte order mark is not part of the first line
    ends.push(from < start ? bytes.subarray(Math.min(start - from, bytes.length)) : bytes);
    splitter.push(decoder.decode(bytes, { stream: true }));
    ctx.progress(phase, to, size);
    await ctx.checkpoint();
  }
  splitter.push(decoder.decode());
  splitter.end();
  ends.end();
  // bytes after the last line break: the last line, without one
  if ((offsets.array[offsets.length - 1] as number) < size) {
    offsets.push(size);
  }
  if (offsets.length !== eols.length + 1) {
    // the two must agree exactly, or every line read back would be shifted
    throw new Error(
      `the line index of a ${encoding} file is out of step (${offsets.length - 1} line ends, ${eols.length} lines)`,
    );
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
