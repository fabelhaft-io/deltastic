import { detectFormat, readHead, type TextFormat } from '../../formats/detect.ts';
import { suggestArrayKeys, type KeySuggestion } from '../../analyze/keys.ts';
import { readJsonTree } from '../../formats/json/parse.ts';
import type { TextEncoding } from '../../formats/text/read.ts';
import type { JsonNode } from '../../model/tree.ts';
import type { TaskContext } from '../../model/task.ts';
import { ReformatError } from '../../reformat/output.ts';
import { DEFAULT_TREE_DIFF_OPTIONS, type TreeDiffOptions } from '../../normalize/tree.ts';
import { diffTrees, type TreeDiff, type TreeStats } from './diff.ts';

/** Whether JSON files are compared by structure (the default) or as text, and how. */
export interface StructureSettings {
  enabled: boolean;
  options: TreeDiffOptions;
}

export const DEFAULT_STRUCTURE_SETTINGS: StructureSettings = { enabled: true, options: DEFAULT_TREE_DIFF_OPTIONS };

export interface TreeSideInfo {
  format: 'json' | 'json5';
  sizeBytes: number;
  encoding: TextEncoding;
  nodes: number;
}

export interface TreeSummary {
  a: TreeSideInfo;
  b: TreeSideInfo;
  stats: TreeStats;
  changes: number;
  exact: boolean;
  options: TreeDiffOptions;
  /** arrays compared by position that seem to have an identifying key */
  suggestions: KeySuggestion[];
}

export interface TreeComparison {
  rootA: JsonNode | null;
  rootB: JsonNode | null;
  diff: TreeDiff;
  summary: TreeSummary;
}

const isJson = (format: TextFormat | null): format is 'json' | 'json5' => format === 'json' || format === 'json5';

/**
 * The JSON formats of both sides if both are JSON / JSON5 (detected, or `forced` by the user), else null - the
 * sides are then compared as text. An empty side counts as the other side's format.
 */
export async function jsonFormats(
  a: Blob,
  b: Blob,
  names: { a: string; b: string },
  forced: TextFormat | 'auto',
): Promise<{ a: 'json' | 'json5'; b: 'json' | 'json5' } | null> {
  if (forced !== 'auto') {
    return isJson(forced) ? { a: forced, b: forced } : null;
  }
  const headA = await readHead(a);
  const headB = await readHead(b);
  if (headA === null || headB === null) {
    return null;
  }
  let formatA = detectFormat(names.a, headA);
  let formatB = detectFormat(names.b, headB);
  if (headA.trim() === '') {
    formatA = formatB;
  } else if (headB.trim() === '') {
    formatB = formatA;
  }
  return isJson(formatA) && isJson(formatB) ? { a: formatA, b: formatB } : null;
}

/**
 * Parses both sides and diffs the trees; null if a side is binary. Throws a `SideError` on a syntax error.
 */
export async function compareJsonFiles(
  a: Blob,
  b: Blob,
  formats: { a: 'json' | 'json5'; b: 'json' | 'json5' },
  options: TreeDiffOptions,
  ctx: TaskContext,
): Promise<TreeComparison | null> {
  const docA = await readJsonTree(a, ctx, 'parse A').catch(sideError('A'));
  const docB = docA ? await readJsonTree(b, ctx, 'parse B').catch(sideError('B')) : null;
  if (!docA || !docB) {
    return null;
  }
  const diff = await diffTrees(docA.root, docB.root, options, ctx);
  const side = (doc: typeof docA, format: 'json' | 'json5'): TreeSideInfo => ({
    format,
    sizeBytes: doc.sizeBytes,
    encoding: doc.encoding,
    nodes: doc.nodes,
  });
  return {
    rootA: docA.root,
    rootB: docB.root,
    diff,
    summary: {
      a: side(docA, formats.a),
      b: side(docB, formats.b),
      stats: diff.stats,
      changes: diff.changes.length,
      exact: diff.exact,
      options,
      suggestions: suggestArrayKeys(diff, docA.root, docB.root),
    },
  };
}

/** A syntax error with the side it is in, so the message can say which file is broken. */
export class SideError extends Error {
  readonly side: 'A' | 'B';
  readonly error: ReformatError;

  constructor(side: 'A' | 'B', error: ReformatError) {
    super(`${side}: ${error.message}`);
    this.name = 'SideError';
    this.side = side;
    this.error = error;
  }
}

/** Wraps syntax errors; anything else (a cancel, out of memory) passes on unchanged. */
function sideError(side: 'A' | 'B') {
  return (error: unknown): never => {
    throw error instanceof ReformatError ? new SideError(side, error) : error;
  };
}
