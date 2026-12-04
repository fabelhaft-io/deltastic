import { CancelledError, type TaskContext } from '../core/model/task.ts';
import {
  StaleError,
  unwrapTransfer,
  type ClientMessage,
  type ErrorCode,
  type RequestSpec,
  type WithTransfer,
  type WorkerMessage,
} from './protocol.ts';
import { tick } from './tick.ts';

/**
 * - `page`: short answers for the views (lines, nodes, rows); served before `work`, never yield themselves.
 * - `work`: long-running (compare, parse, diff); must call `ctx.checkpoint()` between bounded chunks.
 */
export type Priority = 'page' | 'work';

type Outcome<T> = T | WithTransfer<T>;

export interface Handler<S extends RequestSpec> {
  priority: Priority;
  run(params: S['params'], ctx: TaskContext): Outcome<S['result']> | Promise<Outcome<S['result']>>;
}

export type Handlers<M extends { [K in keyof M]: RequestSpec }> = { [K in keyof M]: Handler<M[K]> };

export type Post = (message: WorkerMessage, transfer?: Transferable[]) => void;

export interface DispatcherOptions {
  /** How long work may run before `checkpoint()` actually yields, in ms. 0 = yield at every checkpoint. */
  budgetMs?: number;
  /** Minimum interval between two progress messages of one request, in ms; the final one is always sent. */
  progressIntervalMs?: number;
  now?: () => number;
}

export interface Dispatcher {
  receive(message: ClientMessage): void;
}

interface Job {
  id: number;
  params: unknown;
  key: string | undefined;
  handler: Handler<RequestSpec>;
}

/**
 * The worker side of the protocol: one work queue for everything the worker does.
 *
 * - `work` requests start at once and run until their next checkpoint; once their time budget is used up, a
 *   checkpoint yields to the event loop and then serves all waiting `page` requests before the work continues.
 * - `page` requests wait in a FIFO queue, drained on the next tick or at the next checkpoint of running work.
 * - A waiting request is replaced by a newer one with the same `key` (it ends with `superseded`).
 * - `cancel` removes a waiting request, or aborts a running one at its next checkpoint (it ends with `cancelled`).
 */
export function createDispatcher<M extends { [K in keyof M]: RequestSpec }>(
  handlers: Handlers<M>,
  post: Post,
  options: DispatcherOptions = {},
): Dispatcher {
  const budgetMs = options.budgetMs ?? 8;
  const progressIntervalMs = options.progressIntervalMs ?? 100;
  const now = options.now ?? (() => performance.now());
  const handlersByType = handlers as Record<string, Handler<RequestSpec> | undefined>;

  const pages: Job[] = [];
  const running = new Map<number, AbortController>();
  let draining: Promise<void> | null = null;
  let drainScheduled = false;
  let sliceStart = now();

  function receive(message: ClientMessage): void {
    if (message.kind === 'cancel') {
      cancel(message.target);
      return;
    }
    const handler = handlersByType[message.type];
    if (!handler) {
      fail(message.id, 'failed', `unknown request type "${message.type}"`);
      return;
    }
    const job: Job = { id: message.id, params: message.params, key: message.key, handler };
    if (job.key !== undefined) {
      supersede(job.key);
    }
    if (handler.priority === 'page') {
      pages.push(job);
      scheduleDrain();
    } else {
      void execute(job, 'work');
    }
  }

  function supersede(key: string): void {
    for (const old of pages.filter((job) => job.key === key)) {
      pages.splice(pages.indexOf(old), 1);
      fail(old.id, 'superseded', 'replaced by a newer request');
    }
  }

  function cancel(target: number): void {
    const index = pages.findIndex((job) => job.id === target);
    if (index >= 0) {
      pages.splice(index, 1);
      fail(target, 'cancelled', 'cancelled');
      return;
    }
    running.get(target)?.abort();
  }

  function scheduleDrain(): void {
    if (drainScheduled) {
      return;
    }
    drainScheduled = true;
    void tick().then(() => {
      drainScheduled = false;
      return drainPages();
    });
  }

  function drainPages(): Promise<void> {
    draining ??= (async () => {
      for (let job = pages.shift(); job; job = pages.shift()) {
        await execute(job, 'page');
      }
    })().finally(() => {
      draining = null;
    });
    return draining;
  }

  async function execute(job: Job, priority: Priority): Promise<void> {
    const controller = new AbortController();
    running.set(job.id, controller);
    const progress = throttledProgress(job.id);
    const ctx: TaskContext = {
      signal: controller.signal,
      checkpoint:
        priority === 'work' ? () => workCheckpoint(controller.signal) : () => pageCheckpoint(controller.signal),
      progress: progress.report,
    };
    try {
      if (priority === 'work') {
        sliceStart = now();
      }
      const outcome = await job.handler.run(job.params, ctx);
      progress.flush();
      const { value, transfer } = unwrapTransfer(outcome);
      post({ kind: 'response', id: job.id, result: value }, transfer);
    } catch (error) {
      if (error instanceof CancelledError) {
        fail(job.id, 'cancelled', error.message);
      } else if (error instanceof StaleError) {
        fail(job.id, 'superseded', error.message);
      } else {
        fail(job.id, 'failed', error instanceof Error ? error.message : String(error));
      }
    } finally {
      running.delete(job.id);
    }
  }

  async function workCheckpoint(signal: AbortSignal): Promise<void> {
    throwIfAborted(signal);
    if (now() - sliceStart < budgetMs) {
      return;
    }
    await tick();
    await drainPages();
    sliceStart = now();
    throwIfAborted(signal);
  }

  // pages are short and run inside the drain: yielding there could start the drain again from within itself
  function pageCheckpoint(signal: AbortSignal): Promise<void> {
    throwIfAborted(signal);
    return Promise.resolve();
  }

  function throttledProgress(id: number) {
    let lastSent = -Infinity;
    let held: WorkerMessage | null = null;
    return {
      report(phase: string, done: number, total: number): void {
        const message: WorkerMessage = { kind: 'progress', id, phase, done, total };
        const time = now();
        if (done >= total || time - lastSent >= progressIntervalMs) {
          post(message);
          lastSent = time;
          held = null;
        } else {
          held = message;
        }
      },
      flush(): void {
        if (held) {
          post(held);
          held = null;
        }
      },
    };
  }

  function fail(id: number, code: ErrorCode, message: string): void {
    post({ kind: 'error', id, code, message });
  }

  return { receive };
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw new CancelledError();
  }
}
