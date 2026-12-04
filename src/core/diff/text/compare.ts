import { lineEndingStyle, type TextEncoding, type TextFile } from '../../formats/text/read.ts';
import { EOL } from '../../formats/text/lines.ts';
import type { TaskContext } from '../../model/task.ts';
import { diffSequences, type DiffBlock } from '../sequence.ts';

/**
 * - `exact`: whitespace counts
 * - `trailing`: whitespace at the end of a line is ignored
 * - `all`: all whitespace is ignored (`a b` = `ab`)
 */
export type WhitespaceMode = 'exact' | 'trailing' | 'all';

export interface TextDiffOptions {
  whitespace: WhitespaceMode;
  ignoreCase: boolean;
  /** CRLF / LF / CR and a missing final newline are not a difference (the summary still reports them) */
  ignoreLineEndings: boolean;
}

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
}

export interface TextComparison {
  a: TextFile;
  b: TextFile;
  blocks: DiffBlock[];
  summary: TextSummary;
}

/** The key two lines are compared by, after applying the options. */
export function normalizeLine(line: string, eol: number, options: TextDiffOptions): string {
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

/** Maps every distinct (normalized) line of both files to an integer id. */
async function internLines(
  a: TextFile,
  b: TextFile,
  options: TextDiffOptions,
  ctx: TaskContext,
): Promise<{ idsA: Int32Array; idsB: Int32Array }> {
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
  return { idsA, idsB };
}

export async function compareTextFiles(
  a: TextFile,
  b: TextFile,
  options: TextDiffOptions,
  ctx: TaskContext,
): Promise<TextComparison> {
  const { idsA, idsB } = await internLines(a, b, options, ctx);
  const { blocks, exact } = await diffSequences(idsA, idsB, ctx, { phase: 'diff' });
  return { a, b, blocks, summary: { a: sideInfo(a), b: sideInfo(b), stats: statsOf(blocks), exact, options } };
}

function sideInfo(file: TextFile): TextSideInfo {
  const last = file.eols[file.eols.length - 1];
  return {
    lines: file.lines.length,
    sizeBytes: file.sizeBytes,
    encoding: file.encoding,
    bom: file.bom,
    lineEndings: lineEndingStyle(file.eols),
    finalNewline: last !== undefined && last !== EOL.NONE,
    longestLine: file.lines.reduce((longest, line) => Math.max(longest, line.length), 0),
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
