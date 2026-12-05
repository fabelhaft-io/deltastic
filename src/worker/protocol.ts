/**
 * Messages between the UI and the worker (CLAUDE.md, "Worker protocol"). Plain data, no proxies: what crosses the
 * thread boundary - and whether it is copied or transferred - stays visible.
 */
import type { BytesComparison } from '../core/diff/bytes.ts';
import type { TextDiffOptions, TextSummary } from '../core/diff/text/compare.ts';
import type { ChangeEntry, ChangeFilter, ChangeKind } from '../core/diff/text/changes.ts';
import type { Row, RowLine, ViewMode } from '../core/diff/text/layout.ts';
import type { SearchHit } from '../core/diff/text/search.ts';
import type { ReformatInfo, ReformatSettings } from '../core/reformat/prepare.ts';
import type { StructureSettings, TreeSummary } from '../core/diff/tree/compare.ts';
import type { TreeChangeKind } from '../core/diff/tree/diff.ts';
import type { TreeChangeEntry, TreeChangeFilter, TreeRow } from '../core/diff/tree/view.ts';
import type { TreeExportFormat } from '../core/diff/tree/export.ts';
import type { MovesSummary } from '../core/analyze/moves.ts';
import type { ChangeSelection, PatternGroup } from '../core/analyze/patterns.ts';
import type { SchemaSummary } from '../core/analyze/schema.ts';
import type { ColumnStats, TableHeatmap } from '../core/analyze/table.ts';
import type { ValueSummary } from '../core/analyze/values.ts';
import type { TableSummary } from '../core/diff/table/compare.ts';
import type { TableExportFormat } from '../core/diff/table/export.ts';
import type {
  TableChangeEntry,
  TableChangeFilter,
  TableChangeKind,
  TableColumnInfo,
  TableRow,
} from '../core/diff/table/view.ts';

/** What one request type takes and returns. */
export interface RequestSpec {
  params: unknown;
  result: unknown;
}

/** How two files were compared. */
export type Compared =
  /** `structureError`: the files are JSON but one has a syntax error, so they were compared as text */
  | { kind: 'text'; summary: TextSummary; reformat: ReformatInfo; structureError: string | null }
  /** JSON / JSON5 / XML compared by structure */
  | { kind: 'tree'; summary: TreeSummary }
  /** CSV / TSV or Excel sheets compared as tables (for a workbook: the summary of the first sheet with changes) */
  | { kind: 'table'; summary: TableSummary }
  /**
   * not compared as text: a binary file, or above the hard size limit - only byte by byte; `problem`: why, if it
   * says more than `reason` (e.g. a workbook that can't be read)
   */
  | { kind: 'bytes'; reason: 'binary' | 'too-large'; bytes: BytesComparison; problem: string | null };

/**
 * The result of `compare`; `identicalBytes`: whether the files are the same byte for byte - shown with every
 * result as a check, since options and Reformat can hide differences
 */
export type CompareResult = Compared & { identicalBytes: boolean };

export interface LayoutInfo {
  layoutId: number;
  totalRows: number;
  /** number of changes (navigable blocks) */
  changes: number;
}

export interface SearchInfo {
  /** identifies this search in `searchHit`; a newer search makes older ids stale */
  searchId: number;
  /** hits (lines; an unchanged line counts once) */
  total: number;
}

/** A search hit with its place in the current layout; `folded`: the block to expand to see it. */
export type LocatedHit = SearchHit & { row: number; folded: number | null };

/**
 * Every request type the deltastic worker serves. A new request type gets an entry here and a handler in
 * `handlers.ts`. All but `compare` are page requests about the comparison the worker holds; those taking a
 * `layoutId` fail with `superseded` once a newer layout exists.
 */
export type DeltasticRequests = {
  /** `names`: the file names, for format detection by extension */
  compare: {
    params: {
      a: Blob;
      b: Blob;
      names: { a: string; b: string };
      options: TextDiffOptions;
      reformat: ReformatSettings;
      structure: StructureSettings;
    };
    result: CompareResult;
  };
  /** a side's text as compared - reformatted, if it was - for "Download formatted" */
  formatted: { params: { side: 'a' | 'b' }; result: Blob };

  // the tree view of a structural comparison
  /** the tree collapsed to the changes; `collapsed`: change-tree nodes that are closed */
  treeLayout: { params: { collapsed: number[] }; result: LayoutInfo };
  treeRows: { params: { layoutId: number; from: number; count: number }; result: { from: number; rows: TreeRow[] } };
  treeRuler: { params: { layoutId: number; buckets: number }; result: Uint8Array };
  /** the change-tree node of change `number` (1-based) and its ancestors, to open them and show it */
  treeNodeOf: { params: { number: number }; result: { node: number; ancestors: number[] } | null };
  /** the row of a node in a layout, -1 if hidden */
  treeRowOf: { params: { layoutId: number; node: number }; result: number };
  /** `group`: only the changes of a pattern group (from `treePatterns`) or a path (`treeSelect`), not `filter` */
  treeChanges: {
    params: { from: number; count: number; filter: TreeChangeFilter; group: number | null };
    result: { from: number; entries: TreeChangeEntry[] };
  };
  treeCounts: { params: Record<string, never>; result: Record<TreeChangeKind, number> };
  /** the change patterns, largest first, at most `limit` groups; `total`: all groups */
  treePatterns: { params: { limit: number }; result: { groups: PatternGroup[]; total: number } };
  /** the value view of a pattern group */
  treeValues: { params: { group: number }; result: ValueSummary };
  /** the schema of both trees with the changes per path (schema diff, icicle chart) */
  treeSchema: { params: Record<string, never>; result: SchemaSummary };
  /** the changes at and below a schema path, as a selection for `treeChanges` */
  treeSelect: { params: { pointer: string }; result: ChangeSelection };
  /** the moves of a `moved` pattern group, or (null) of all moved changes */
  treeMoves: { params: { group: number | null }; result: MovesSummary | null };
  /** the changes as a file: JSON, CSV or JSON Patch */
  treeExport: { params: { format: TreeExportFormat; names: { a: string; b: string } }; result: Blob };
  // the grid of a table comparison
  /** `changesOnly`: unchanged rows folded (but around changes); `expanded`: folds opened (their ids) */
  tableLayout: { params: { changesOnly: boolean; expanded: number[] }; result: LayoutInfo };
  /** rows with the cells of the given merged columns (at most `MAX_COLUMNS_PER_REQUEST`) */
  tableRows: {
    params: { layoutId: number; from: number; count: number; columns: number[] };
    result: { from: number; rows: TableRow[] };
  };
  tableRuler: { params: { layoutId: number; buckets: number }; result: Uint8Array };
  /** the merged columns, for the grid header */
  tableColumns: { params: Record<string, never>; result: TableColumnInfo[] };
  /** where change `number` (1-based) is in a layout: display row (-1 for a column change) and merged column */
  tableLocate: { params: { layoutId: number; number: number }; result: { row: number; column: number } | null };
  tableChanges: {
    params: { from: number; count: number; filter: TableChangeFilter; group: number | null };
    result: { from: number; entries: TableChangeEntry[] };
  };
  tableCounts: { params: Record<string, never>; result: Record<TableChangeKind, number> };
  /** change patterns per column, largest first */
  tablePatterns: { params: { limit: number }; result: { groups: PatternGroup[]; total: number } };
  /** the value view of a pattern group (a column's changed cells) */
  tableValues: { params: { group: number }; result: ValueSummary };
  /** per column: fill rate, distinct values, type and range on both sides */
  tableColumnStats: { params: Record<string, never>; result: ColumnStats[] };
  /** rows matched by key that are in another order in B; null if none (or matched by position) */
  tableMoves: { params: Record<string, never>; result: MovesSummary | null };
  /** changes per region: at most `buckets` row buckets × all columns */
  tableHeatmap: { params: { buckets: number }; result: TableHeatmap };
  /** switches to another sheet of a workbook comparison: its summary; layouts and patterns start over */
  tableSheet: { params: { index: number }; result: TableSummary };
  tableExport: { params: { format: TableExportFormat; names: { a: string; b: string } }; result: Blob };
  /** `context: null` shows all lines */
  layout: { params: { mode: ViewMode; context: number | null; expanded: number[] }; result: LayoutInfo };
  rows: { params: { layoutId: number; from: number; count: number }; result: { from: number; rows: Row[] } };
  ruler: { params: { layoutId: number; buckets: number }; result: Uint8Array };
  navigate: {
    params: { layoutId: number; row: number; direction: 'next' | 'previous' };
    result: { row: number; number: number } | null;
  };
  lineDetail: { params: { a: number | null; b: number | null }; result: { a: RowLine | null; b: RowLine | null } };
  /** first row of change `number` (1-based) */
  changeRow: { params: { layoutId: number; number: number }; result: number | null };
  /** the "changed values" list, page by page (0-based `from`), all changes or those of one kind */
  changes: {
    params: { from: number; count: number; filter: ChangeFilter };
    result: { from: number; entries: ChangeEntry[] };
  };
  /** number of changes per kind, for the list's filter */
  changeCounts: { params: Record<string, never>; result: Record<ChangeKind, number> };
  /** work: searches both files; an empty query clears the search */
  search: { params: { query: string; caseSensitive: boolean }; result: SearchInfo };
  /** a hit by index, or the next / previous one from a row */
  searchHit: {
    params: {
      layoutId: number;
      searchId: number;
      target: { index: number } | { row: number; direction: 'next' | 'previous' };
    };
    result: LocatedHit | null;
  };
};

/**
 * - `superseded`: replaced by a newer request with the same `key` before it started, or it refers to replaced
 *   state (an old layout)
 * - `cancelled`: cancelled via `cancel`, or the worker was terminated
 * - `failed`: the handler threw, or the request type is unknown
 * - `crashed`: the worker died (e.g. out of memory) - only raised by the client, never sent by the worker
 */
export type ErrorCode = 'superseded' | 'cancelled' | 'failed' | 'crashed';

/** Thrown by a handler when a request refers to state that has been replaced; reported as `superseded`. */
export class StaleError extends Error {
  constructor(message = 'refers to replaced state') {
    super(message);
    this.name = 'StaleError';
  }
}

/** UI -> worker. */
export type ClientMessage =
  | {
      kind: 'request';
      id: number;
      type: string;
      params: unknown;
      /** Requests with the same key replace each other while waiting, e.g. `rows`. */
      key?: string;
    }
  | { kind: 'cancel'; target: number };

/** Worker -> UI. Every request ends with exactly one `response` or `error`. */
export type WorkerMessage =
  | { kind: 'response'; id: number; result: unknown }
  | { kind: 'error'; id: number; code: ErrorCode; message: string }
  | { kind: 'progress'; id: number; phase: string; done: number; total: number };

const TRANSFER = Symbol('transfer');

/** A handler result whose buffers are transferred (moved) to the UI instead of copied. */
export interface WithTransfer<T> {
  readonly [TRANSFER]: true;
  readonly value: T;
  readonly transfer: Transferable[];
}

export function withTransfer<T>(value: T, transfer: Transferable[]): WithTransfer<T> {
  return { [TRANSFER]: true, value, transfer };
}

export function unwrapTransfer<T>(outcome: T | WithTransfer<T>): { value: T; transfer: Transferable[] } {
  if (typeof outcome === 'object' && outcome !== null && TRANSFER in outcome) {
    return { value: outcome.value, transfer: outcome.transfer };
  }
  return { value: outcome, transfer: [] };
}
