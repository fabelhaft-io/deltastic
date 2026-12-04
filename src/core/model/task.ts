/**
 * What a long-running step (parse, diff, analyze) gets from whoever runs it - the worker's dispatcher, a test, a
 * CLI. `core/` only knows this interface, never the worker itself.
 *
 * Contract: a step processes bounded chunks and calls `await ctx.checkpoint()` between them (CLAUDE.md, "Worker
 * protocol"). The call is cheap - it only yields when the runner's time budget is used up - so call it often.
 */
export interface TaskContext {
  /** Aborted when the request is cancelled; `checkpoint()` then throws a {@link CancelledError}. */
  readonly signal: AbortSignal;

  /**
   * Gives the runner a chance to serve other work (page requests) and to cancel this step. Throws a
   * {@link CancelledError} if the request was cancelled.
   */
  checkpoint(): Promise<void>;

  /** Reports progress of the current phase; the runner throttles what it passes on. */
  progress(phase: string, done: number, total: number): void;
}

export class CancelledError extends Error {
  constructor(message = 'cancelled') {
    super(message);
    this.name = 'CancelledError';
  }
}

/** A context that never yields, never cancels and drops progress - for tests and synchronous callers. */
export function immediateContext(signal: AbortSignal = new AbortController().signal): TaskContext {
  return {
    signal,
    checkpoint: () => (signal.aborted ? Promise.reject(new CancelledError()) : Promise.resolve()),
    progress: () => {},
  };
}
