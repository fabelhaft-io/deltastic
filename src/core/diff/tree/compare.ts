import { detectFormat, readHead, type TextFormat } from '../../formats/detect.ts';
import { suggestArrayKeys, type KeySuggestion } from '../../analyze/keys.ts';
import { readJsonTree } from '../../formats/json/parse.ts';
import type { TextEncoding } from '../../formats/text/read.ts';
import { readXmlTrees, type XmlNamespaces } from '../../formats/xml/parse.ts';
import { LIMITS } from '../../limits.ts';
import { TreeBudget } from '../../model/budget.ts';
import type { JsonNode, PathStyle } from '../../model/tree.ts';
import type { TaskContext } from '../../model/task.ts';
import { ReformatError } from '../../reformat/output.ts';
import { DEFAULT_TREE_DIFF_OPTIONS, type TreeDiffOptions } from '../../normalize/tree.ts';
import { diffTrees, type TreeDiff, type TreeStats } from './diff.ts';
import { DEFAULT_TABLE_DIFF_OPTIONS } from '../table/diff.ts';
import type { TableSettings } from '../table/compare.ts';

/** Whether JSON / JSON5 / XML / CSV files are compared by structure (the default) or as text, and how. */
export interface StructureSettings {
  enabled: boolean;
  options: TreeDiffOptions;
  /** XML namespace prefixes: kept as written, or stripped (with the `xmlns` declarations) */
  xmlNamespaces: XmlNamespaces;
  /** CSV / TSV as tables */
  table: TableSettings;
}

export const DEFAULT_STRUCTURE_SETTINGS: StructureSettings = {
  enabled: true,
  options: DEFAULT_TREE_DIFF_OPTIONS,
  xmlNamespaces: 'keep',
  table: { header: 'auto', options: DEFAULT_TABLE_DIFF_OPTIONS, formulas: false },
};

/** The formats compared by structure. */
export type TreeFormat = 'json' | 'json5' | 'xml';

export interface TreeSideInfo {
  format: TreeFormat;
  sizeBytes: number;
  encoding: TextEncoding;
  nodes: number;
}

export interface TreeSummary {
  a: TreeSideInfo;
  b: TreeSideInfo;
  /** how paths are shown: XML like XPath */
  style: PathStyle;
  stats: TreeStats;
  changes: number;
  exact: boolean;
  options: TreeDiffOptions;
  xmlNamespaces: XmlNamespaces;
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
 * The formats of both sides if both are JSON / JSON5, or both XML (detected, or `forced` by the user), else null -
 * the sides are then compared as text. An empty side counts as the other side's format.
 */
export async function treeFormats(
  a: Blob,
  b: Blob,
  names: { a: string; b: string },
  forced: TextFormat | 'auto',
): Promise<{ a: TreeFormat; b: TreeFormat } | null> {
  if (forced !== 'auto') {
    return isJson(forced) || forced === 'xml' ? { a: forced, b: forced } : null;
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
  if (isJson(formatA) && isJson(formatB)) {
    return { a: formatA, b: formatB };
  }
  return formatA === 'xml' && formatB === 'xml' ? { a: 'xml', b: 'xml' } : null;
}

interface ParsedSide {
  root: JsonNode | null;
  nodes: number;
  sizeBytes: number;
  encoding: TextEncoding;
}

/**
 * Parses both sides and diffs the trees; null if a side is binary. Throws a `SideError` on a syntax error, a
 * `BudgetError` if the values of both and the changes need more than `budget` (`LIMITS.tree`).
 */
export async function compareTreeFiles(
  a: Blob,
  b: Blob,
  formats: { a: TreeFormat; b: TreeFormat },
  settings: Pick<StructureSettings, 'options' | 'xmlNamespaces'>,
  ctx: TaskContext,
  budget = new TreeBudget(LIMITS.tree.budget, LIMITS.tree.changeUnits),
): Promise<TreeComparison | null> {
  const { options, xmlNamespaces } = settings;
  let docs: { a: ParsedSide; b: ParsedSide } | null;
  if (formats.a === 'xml') {
    docs = await readXmlTrees(a, b, xmlNamespaces, ctx, sideError, budget);
  } else {
    const docA = await readJsonTree(a, ctx, 'parse A', budget).catch(sideError('A'));
    const docB = docA ? await readJsonTree(b, ctx, 'parse B', budget).catch(sideError('B')) : null;
    docs = docA && docB ? { a: docA, b: docB } : null;
  }
  if (!docs) {
    return null;
  }
  const { a: docA, b: docB } = docs;
  const style: PathStyle = formats.a === 'xml' ? 'xml' : 'json';
  const diff = await diffTrees(docA.root, docB.root, options, ctx, budget);
  const side = (doc: ParsedSide, format: TreeFormat): TreeSideInfo => ({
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
      style,
      stats: diff.stats,
      changes: diff.changes.length,
      exact: diff.exact,
      options,
      xmlNamespaces,
      suggestions: suggestArrayKeys(diff, docA.root, docB.root, style),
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
