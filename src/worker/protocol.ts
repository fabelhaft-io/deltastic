/**
 * Messages between the UI and the worker (CLAUDE.md, "Worker protocol"). Plain data, no proxies: what crosses the
 * thread boundary - and whether it is copied or transferred - stays visible.
 */
import type { BytesComparison } from '../core/diff/bytes.ts';

/** What one request type takes and returns. */
export interface RequestSpec {
  params: unknown;
  result: unknown;
}

/** Every request type the deltastic worker serves. A new request type gets an entry here and a handler. */
export type DeltasticRequests = {
  /** M0: byte-level comparison of two files (read in chunks); the structural diffs follow in M1+. */
  compare: { params: { a: Blob; b: Blob }; result: BytesComparison };
};

/**
 * - `superseded`: a newer request with the same `key` replaced this one before it started (fast scrolling)
 * - `cancelled`: cancelled via `cancel`, or the worker was terminated
 * - `failed`: the handler threw, or the request type is unknown
 * - `crashed`: the worker died (e.g. out of memory) - only raised by the client, never sent by the worker
 */
export type ErrorCode = 'superseded' | 'cancelled' | 'failed' | 'crashed';

/** UI -> worker. */
export type ClientMessage =
  | {
      kind: 'request';
      id: number;
      type: string;
      params: unknown;
      /** Requests with the same key replace each other while waiting, e.g. `lines:<view>`. */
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
