import type { TaskContext } from '../../model/task.ts';
import { EOL, LineSplitter, type EolCode } from './lines.ts';

export type TextEncoding = 'utf-8' | 'utf-16le' | 'utf-16be' | 'windows-1252';

export interface TextFile {
  encoding: TextEncoding;
  /** the file starts with a byte order mark (not part of the first line) */
  bom: boolean;
  lines: string[];
  /** line ending per line, see {@link EOL} */
  eols: Uint8Array;
  sizeBytes: number;
}

export type ReadResult = { kind: 'text'; file: TextFile } | { kind: 'binary'; sizeBytes: number };

/** How much of the start of a file is inspected for a byte order mark and NUL bytes. */
const SNIFF_BYTES = 8192;

interface Sniffed {
  /** set by a byte order mark; `null` = no BOM, try UTF-8 and fall back to windows-1252 */
  encoding: TextEncoding | null;
  binary: boolean;
}

export function sniff(head: Uint8Array): Sniffed {
  if (head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf) {
    return { encoding: 'utf-8', binary: false };
  }
  if (head[0] === 0xff && head[1] === 0xfe) {
    return { encoding: 'utf-16le', binary: false };
  }
  if (head[0] === 0xfe && head[1] === 0xff) {
    return { encoding: 'utf-16be', binary: false };
  }
  // text files don't contain NUL bytes (UTF-16 without BOM is treated as binary)
  return { encoding: null, binary: head.includes(0) };
}

/**
 * Reads a file as text in chunks: the encoding comes from a byte order mark, else UTF-8 is tried (strictly) and
 * windows-1252 is the fallback. Files with NUL bytes near the start count as binary and are not decoded.
 */
export async function readText(
  blob: Blob,
  ctx: TaskContext,
  phase: string,
  chunkSize: number = 1 << 20,
): Promise<ReadResult> {
  const head = new Uint8Array(await blob.slice(0, SNIFF_BYTES).arrayBuffer());
  const sniffed = sniff(head);
  if (sniffed.binary) {
    return { kind: 'binary', sizeBytes: blob.size };
  }
  if (sniffed.encoding) {
    return { kind: 'text', file: await decode(blob, sniffed.encoding, true, false, ctx, phase, chunkSize) };
  }
  try {
    return { kind: 'text', file: await decode(blob, 'utf-8', false, true, ctx, phase, chunkSize) };
  } catch (error) {
    // TextDecoder throws a TypeError on invalid UTF-8 in fatal mode; everything else (e.g. cancel) passes on
    if (!(error instanceof TypeError)) {
      throw error;
    }
    return { kind: 'text', file: await decode(blob, 'windows-1252', false, false, ctx, phase, chunkSize) };
  }
}

async function decode(
  blob: Blob,
  encoding: TextEncoding,
  bom: boolean,
  fatal: boolean,
  ctx: TaskContext,
  phase: string,
  chunkSize: number,
): Promise<TextFile> {
  // ignoreBOM: false = the decoder removes a BOM itself
  const decoder = new TextDecoder(encoding, { fatal, ignoreBOM: false });
  const splitter = new LineSplitter();
  const size = blob.size;
  ctx.progress(phase, 0, size);
  for (let offset = 0; offset < size; offset += chunkSize) {
    const end = Math.min(offset + chunkSize, size);
    const bytes = await blob.slice(offset, end).arrayBuffer();
    splitter.push(decoder.decode(bytes, { stream: true }));
    ctx.progress(phase, end, size);
    await ctx.checkpoint();
  }
  splitter.push(decoder.decode());
  const { lines, eols } = splitter.end();
  return { encoding, bom, lines, eols, sizeBytes: size };
}

/** The dominant line ending of a file (`none` for files without line breaks, `mixed` if no style has > 90 %). */
export function lineEndingStyle(eols: Uint8Array): 'LF' | 'CRLF' | 'CR' | 'mixed' | 'none' {
  const counts = [0, 0, 0, 0];
  for (const eol of eols) {
    counts[eol] = (counts[eol] ?? 0) + 1;
  }
  const breaks = (counts[EOL.LF] ?? 0) + (counts[EOL.CRLF] ?? 0) + (counts[EOL.CR] ?? 0);
  if (breaks === 0) {
    return 'none';
  }
  const styles: [EolCode, 'LF' | 'CRLF' | 'CR'][] = [
    [EOL.LF, 'LF'],
    [EOL.CRLF, 'CRLF'],
    [EOL.CR, 'CR'],
  ];
  for (const [code, name] of styles) {
    if ((counts[code] ?? 0) >= breaks * 0.9) {
      return name;
    }
  }
  return 'mixed';
}
