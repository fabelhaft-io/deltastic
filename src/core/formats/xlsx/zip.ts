import type { TaskContext } from '../../model/task.ts';

/**
 * A minimal zip reader for `.xlsx` (CLAUDE.md, "Excel"): the central directory, then single entries - stored or
 * deflated - decompressed with the platform's `DecompressionStream` (works in workers, no library) and decoded as
 * UTF-8 text chunk by chunk. ZIP64 sizes and offsets are understood; encrypted entries are refused. What an entry
 * unpacks to is counted against a budget, so a zip bomb stops with an error instead of filling the memory.
 */

export interface ZipEntry {
  name: string;
  /** 0 stored, 8 deflated */
  method: number;
  compressedSize: number;
  size: number;
  /** of the local file header */
  offset: number;
  encrypted: boolean;
}

/** Not a zip file, or a broken / unsupported one. */
export class ZipError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ZipError';
  }
}

const EOCD = 0x06054b50;
const ZIP64_LOCATOR = 0x07064b50;
const ZIP64_EOCD = 0x06064b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
const MAX_32 = 0xffffffff;

async function bytesOf(blob: Blob, start: number, end: number): Promise<DataView> {
  return new DataView(await blob.slice(start, end).arrayBuffer());
}

const u64 = (view: DataView, at: number) => Number(view.getBigUint64(at, true));

/** Whether a file starts like a zip archive. */
export async function looksLikeZip(blob: Blob): Promise<boolean> {
  if (blob.size < 22) {
    return false;
  }
  const head = await bytesOf(blob, 0, 4);
  return head.getUint32(0, true) === LOCAL;
}

/** The entries of a zip archive by name. */
export async function readZipDirectory(blob: Blob): Promise<Map<string, ZipEntry>> {
  const tailStart = Math.max(0, blob.size - 65557);
  const tail = await bytesOf(blob, tailStart, blob.size);
  let at = -1;
  for (let i = tail.byteLength - 22; i >= 0; i--) {
    if (tail.getUint32(i, true) === EOCD) {
      at = i;
      break;
    }
  }
  if (at < 0) {
    throw new ZipError('not a zip archive (no end of central directory)');
  }
  let count = tail.getUint16(at + 10, true);
  let size = tail.getUint32(at + 12, true);
  let offset = tail.getUint32(at + 16, true);
  if (count === 0xffff || size === MAX_32 || offset === MAX_32) {
    const locator = at - 20;
    if (locator < 0 || tail.getUint32(locator, true) !== ZIP64_LOCATOR) {
      throw new ZipError('ZIP64 archive without its locator');
    }
    const eocd64At = u64(tail, locator + 8);
    if (eocd64At + 56 > blob.size) {
      throw new ZipError('the ZIP64 end of central directory lies outside the file');
    }
    const eocd64 = await bytesOf(blob, eocd64At, eocd64At + 56);
    if (eocd64.getUint32(0, true) !== ZIP64_EOCD) {
      throw new ZipError('broken ZIP64 end of central directory');
    }
    count = u64(eocd64, 32);
    size = u64(eocd64, 40);
    offset = u64(eocd64, 48);
  }
  if (offset + size > blob.size) {
    throw new ZipError('the central directory lies outside the file');
  }
  const directory = await bytesOf(blob, offset, offset + size);
  const decoder = new TextDecoder();
  const entries = new Map<string, ZipEntry>();
  let p = 0;
  for (let i = 0; i < count; i++) {
    if (p + 46 > directory.byteLength || directory.getUint32(p, true) !== CENTRAL) {
      throw new ZipError('broken central directory');
    }
    const flags = directory.getUint16(p + 8, true);
    const method = directory.getUint16(p + 10, true);
    let compressedSize = directory.getUint32(p + 20, true);
    let entrySize = directory.getUint32(p + 24, true);
    const nameLength = directory.getUint16(p + 28, true);
    const extraLength = directory.getUint16(p + 30, true);
    const commentLength = directory.getUint16(p + 32, true);
    let local = directory.getUint32(p + 42, true);
    if (p + 46 + nameLength + extraLength + commentLength > directory.byteLength) {
      throw new ZipError('broken central directory (an entry runs past its end)');
    }
    const name = decoder.decode(new Uint8Array(directory.buffer, directory.byteOffset + p + 46, nameLength));
    // ZIP64 extra field: the 64-bit values of the fields that are 0xFFFFFFFF, in this order
    let e = p + 46 + nameLength;
    const extraEnd = e + extraLength;
    while (e + 4 <= extraEnd) {
      const id = directory.getUint16(e, true);
      const length = directory.getUint16(e + 2, true);
      const fieldEnd = Math.min(e + 4 + length, extraEnd);
      if (id === 1) {
        let f = e + 4;
        const next = () => {
          if (f + 8 > fieldEnd) {
            throw new ZipError(`broken ZIP64 extra field of ${name}`);
          }
          f += 8;
          return u64(directory, f - 8);
        };
        if (entrySize === MAX_32) {
          entrySize = next();
        }
        if (compressedSize === MAX_32) {
          compressedSize = next();
        }
        if (local === MAX_32) {
          local = next();
        }
      }
      e += 4 + length;
    }
    entries.set(name, { name, method, compressedSize, size: entrySize, offset: local, encrypted: (flags & 1) === 1 });
    p = extraEnd + commentLength;
  }
  return entries;
}

/** The unpack budget is used up: the archive is too large (or a zip bomb). */
export class UnpackLimitError extends ZipError {
  constructor() {
    super('it unpacks to more data than the browser can compare');
    this.name = 'UnpackLimitError';
  }
}

/** How many bytes may be unpacked in all (shared by the entries of one file, or of both sides). */
export interface UnpackBudget {
  remaining: number;
}

/**
 * Unpacks an entry and passes its text (UTF-8) to `onText` chunk by chunk. Throws a `ZipError` if the entry is
 * encrypted, uses another compression method, can't be unpacked (corrupt data) or unpacks to more than the budget
 * allows. Errors of `onText` and of the context (cancelled) pass through unchanged.
 */
export async function readZipText(
  blob: Blob,
  entry: ZipEntry,
  budget: UnpackBudget,
  ctx: TaskContext,
  onText: (text: string) => void,
): Promise<void> {
  if (entry.encrypted) {
    throw new ZipError(`${entry.name} is encrypted (password-protected workbooks can't be read)`);
  }
  if (entry.method !== 0 && entry.method !== 8) {
    throw new ZipError(`${entry.name} uses an unsupported compression method (${entry.method})`);
  }
  const header = await bytesOf(blob, entry.offset, entry.offset + 30);
  if (header.byteLength < 30 || header.getUint32(0, true) !== LOCAL) {
    throw new ZipError(`broken local header of ${entry.name}`);
  }
  const start = entry.offset + 30 + header.getUint16(26, true) + header.getUint16(28, true);
  const data = blob.slice(start, start + entry.compressedSize);
  const stream =
    entry.method === 8
      ? data
          .stream()
          .pipeThrough(new DecompressionStream('deflate-raw') as ReadableWritablePair<Uint8Array, Uint8Array>)
      : data.stream();
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let finished = false;
  try {
    for (;;) {
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try {
        chunk = await reader.read();
      } catch (error) {
        // DecompressionStream rejects corrupt or truncated data with a TypeError
        const reason = error instanceof Error && error.message !== '' ? error.message : 'corrupt data';
        throw new ZipError(`${entry.name} can't be unpacked (${reason})`);
      }
      const { done, value } = chunk;
      if (done) {
        finished = true;
        break;
      }
      budget.remaining -= value.byteLength;
      if (budget.remaining < 0) {
        throw new UnpackLimitError();
      }
      onText(decoder.decode(value, { stream: true }));
      await ctx.checkpoint();
    }
  } finally {
    if (!finished) {
      // stops the decompression; the stream may have failed already
      await reader.cancel().catch(() => undefined);
    }
    reader.releaseLock();
  }
  onText(decoder.decode());
}
