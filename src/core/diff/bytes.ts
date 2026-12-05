import type { TaskContext } from '../model/task.ts';

export interface BytesComparison {
  sizeA: number;
  sizeB: number;
  identical: boolean;
  /** Byte offset of the first difference (the shorter size if one file is a prefix of the other), else `null`. */
  firstDifferenceAt: number | null;
}

/** 1 MiB: large enough to keep per-chunk overhead low, small enough to stay responsive between checkpoints. */
export const DEFAULT_CHUNK_SIZE = 1 << 20;

/**
 * Compares two files byte by byte, reading both in chunks via `Blob.slice` - neither file is ever held in memory
 * as a whole. Stops at the first difference.
 */
export async function compareBytes(
  a: Blob,
  b: Blob,
  ctx: TaskContext,
  chunkSize: number = DEFAULT_CHUNK_SIZE,
  phase = 'read',
): Promise<BytesComparison> {
  const sizeA = a.size;
  const sizeB = b.size;
  const common = Math.min(sizeA, sizeB);

  ctx.progress(phase, 0, common);
  for (let offset = 0; offset < common; offset += chunkSize) {
    const end = Math.min(offset + chunkSize, common);
    const [bufferA, bufferB] = await Promise.all([
      a.slice(offset, end).arrayBuffer(),
      b.slice(offset, end).arrayBuffer(),
    ]);
    const bytesA = new Uint8Array(bufferA);
    const bytesB = new Uint8Array(bufferB);
    for (let i = 0; i < bytesA.length; i++) {
      if (bytesA[i] !== bytesB[i]) {
        return { sizeA, sizeB, identical: false, firstDifferenceAt: offset + i };
      }
    }
    ctx.progress(phase, end, common);
    await ctx.checkpoint();
  }

  if (sizeA !== sizeB) {
    return { sizeA, sizeB, identical: false, firstDifferenceAt: common };
  }
  return { sizeA, sizeB, identical: true, firstDifferenceAt: null };
}

/**
 * Whether two files are the same byte for byte: files of different sizes never are (nothing is read), others are
 * read up to their first difference.
 */
export async function sameBytes(a: Blob, b: Blob, ctx: TaskContext): Promise<boolean> {
  if (a.size !== b.size) {
    return false;
  }
  return (await compareBytes(a, b, ctx, DEFAULT_CHUNK_SIZE, 'bytes')).identical;
}
