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

/** What one request type takes and returns. */
export interface RequestSpec {
  params: unknown;
  result: unknown;
}

export type CompareResult =
  | { kind: 'text'; summary: TextSummary; reformat: ReformatInfo }
  /** not compared as text: a binary file, or above the hard size limit - only byte by byte */
  | { kind: 'bytes'; reason: 'binary' | 'too-large'; bytes: BytesComparison };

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
    params: { a: Blob; b: Blob; names: { a: string; b: string }; options: TextDiffOptions; reformat: ReformatSettings };
    result: CompareResult;
  };
  /** a side's text as compared - reformatted, if it was - for "Download formatted" */
  formatted: { params: { side: 'a' | 'b' }; result: Blob };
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
