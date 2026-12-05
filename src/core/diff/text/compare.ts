import { indexText, internHashes } from '../../formats/text/indexed.ts';
import { normalizeLine, type LineKeyOptions } from '../../formats/text/key.ts';
import { EOL } from '../../formats/text/lines.ts';
import { lineEndingStyle, type TextEncoding, type TextFile } from '../../formats/text/read.ts';
import { IndexedLines, MemoryLines, type LineSource } from '../../formats/text/source.ts';
import { pairSimilarLines } from './pairing.ts';
import type { TaskContext } from '../../model/task.ts';
import { diffSequences, type DiffBlock } from '../sequence.ts';

// the key of a line is defined next to the index mode, which also computes it piece by piece
export { normalizeLine };
export type { WhitespaceMode } from '../../formats/text/key.ts';

/** What makes two lines equal: whitespace, case, line endings (see `LineKeyOptions`). */
export type TextDiffOptions = LineKeyOptions;

export const DEFAULT_TEXT_DIFF_OPTIONS: TextDiffOptions = {
  whitespace: 'exact',
  ignoreCase: false,
  ignoreLineEndings: true,
};

export interface TextSideInfo {
  lines: number;
  sizeBytes: number;
  encoding: TextEncoding;
  bom: boolean;
  lineEndings: ReturnType<typeof lineEndingStyle>;
  finalNewline: boolean;
  /** characters of the longest line (for the horizontal scroll range) */
  longestLine: number;
}

export interface TextStats {
  /** lines only in B */
  added: number;
  /** lines only in A */
  removed: number;
  /** lines paired up inside replaced blocks */
  modified: number;
  /** number of non-equal blocks */
  changes: number;
}

export interface TextSummary {
  a: TextSideInfo;
  b: TextSideInfo;
  stats: TextStats;
  /** see `SequenceDiff.exact` */
  exact: boolean;
  options: TextDiffOptions;
  /** index mode: the lines are read from the files as they are shown (large files) */
  indexed: boolean;
}

/** One side of a comparison: its lines (in memory or read back from the file) and what the summary reports. */
export interface TextSide {
  lines: LineSource;
  eols: Uint8Array;
  encoding: TextEncoding;
  bom: boolean;
  sizeBytes: number;
  longestLine: number;
}

export interface TextComparison {
  a: TextSide;
  b: TextSide;
  blocks: DiffBlock[];
  summary: TextSummary;
}

/** Maps every distinct (normalized) line of both files to an integer id. */
async function internLines(
  a: TextFile,
  b: TextFile,
  options: TextDiffOptions,
  ctx: TaskContext,
): Promise<{ idsA: Int32Array; idsB: Int32Array; idCount: number }> {
  const ids = new Map<string, number>();
  const total = a.lines.length + b.lines.length;
  let done = 0;
  const intern = async (file: TextFile) => {
    const result = new Int32Array(file.lines.length);
    for (let i = 0; i < file.lines.length; i++) {
      const key = normalizeLine(file.lines[i] as string, file.eols[i] as number, options);
      let id = ids.get(key);
      if (id === undefined) {
        id = ids.size;
        ids.set(key, id);
      }
      result[i] = id;
      if ((++done & 0x3fff) === 0) {
        ctx.progress('index', done, total);
        await ctx.checkpoint();
      }
    }
    return result;
  };
  ctx.progress('index', 0, total);
  const idsA = await intern(a);
  const idsB = await intern(b);
  ctx.progress('index', total, total);
  return { idsA, idsB, idCount: ids.size };
}

/** Compares two texts held in memory. */
export async function compareTextFiles(
  a: TextFile,
  b: TextFile,
  options: TextDiffOptions,
  ctx: TaskContext,
): Promise<TextComparison> {
  const { idsA, idsB, idCount } = await internLines(a, b, options, ctx);
  const { blocks, exact } = await diffSequences(idsA, idsB, ctx, { phase: 'diff', idCount });
  const sideA = memorySide(a);
  const sideB = memorySide(b);
  const paired = await pairSimilarLines(blocks, sideA.lines, sideB.lines, ctx);
  return comparisonOf(sideA, sideB, paired, exact, options, false);
}

/**
 * Index mode: compares two large files without holding their text - each is read once into a line index (offset,
 * line ending and key hash per line), the diff runs on the interned hashes, the views read lines back from the
 * files. Null if a file is binary.
 */
export async function compareIndexedFiles(
  a: Blob,
  b: Blob,
  options: TextDiffOptions,
  ctx: TaskContext,
): Promise<TextComparison | null> {
  const indexA = await indexText(a, options, ctx, 'read A');
  if (indexA.kind === 'binary') {
    return null;
  }
  const indexB = await indexText(b, options, ctx, 'read B');
  if (indexB.kind === 'binary') {
    return null;
  }
  const { idsA, idsB, idCount } = await internHashes(indexA.index, indexB.index, ctx);
  const { blocks, exact } = await diffSequences(idsA, idsB, ctx, { phase: 'diff', idCount });
  const side = (blob: Blob, index: typeof indexA.index): TextSide => ({
    lines: new IndexedLines(blob, index),
    eols: index.eols,
    encoding: index.encoding,
    bom: index.bom,
    sizeBytes: index.sizeBytes,
    longestLine: index.longestLine,
  });
  const sideA = side(a, indexA.index);
  const sideB = side(b, indexB.index);
  const paired = await pairSimilarLines(blocks, sideA.lines, sideB.lines, ctx);
  return comparisonOf(sideA, sideB, paired, exact, options, true);
}

function memorySide(file: TextFile): TextSide {
  return {
    lines: new MemoryLines(file.lines),
    eols: file.eols,
    encoding: file.encoding,
    bom: file.bom,
    sizeBytes: file.sizeBytes,
    longestLine: file.lines.reduce((longest, line) => Math.max(longest, line.length), 0),
  };
}

function comparisonOf(
  a: TextSide,
  b: TextSide,
  blocks: DiffBlock[],
  exact: boolean,
  options: TextDiffOptions,
  indexed: boolean,
): TextComparison {
  return { a, b, blocks, summary: { a: sideInfo(a), b: sideInfo(b), stats: statsOf(blocks), exact, options, indexed } };
}

function sideInfo(side: TextSide): TextSideInfo {
  const last = side.eols[side.eols.length - 1];
  return {
    lines: side.lines.length,
    sizeBytes: side.sizeBytes,
    encoding: side.encoding,
    bom: side.bom,
    lineEndings: lineEndingStyle(side.eols),
    finalNewline: last !== undefined && last !== EOL.NONE,
    longestLine: side.longestLine,
  };
}

export function statsOf(blocks: DiffBlock[]): TextStats {
  const stats: TextStats = { added: 0, removed: 0, modified: 0, changes: 0 };
  for (const block of blocks) {
    const lengthA = block.aEnd - block.aStart;
    const lengthB = block.bEnd - block.bStart;
    switch (block.kind) {
      case 'equal':
        continue;
      case 'delete':
        stats.removed += lengthA;
        break;
      case 'insert':
        stats.added += lengthB;
        break;
      case 'replace': {
        const paired = Math.min(lengthA, lengthB);
        stats.modified += paired;
        stats.removed += lengthA - paired;
        stats.added += lengthB - paired;
        break;
      }
    }
    stats.changes++;
  }
  return stats;
}
