import type { ClientMessage, ErrorCode, RequestSpec, WorkerMessage } from './protocol.ts';

export type WorkerLike = Pick<Worker, 'postMessage' | 'addEventListener' | 'terminate'>;

export class RequestError extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode, message: string) {
    super(message);
    this.name = 'RequestError';
    this.code = code;
  }
}

export interface Progress {
  phase: string;
  done: number;
  total: number;
}

export interface RequestOptions {
  /** Waiting requests with the same key are replaced by this one (e.g. `lines:<view>` while scrolling). */
  key?: string;
  /** Aborting sends `cancel`; the promise then rejects with code `cancelled`. */
  signal?: AbortSignal;
  onProgress?: (progress: Progress) => void;
  /** Buffers in `params` to move to the worker instead of copying them. */
  transfer?: Transferable[];
}

export interface WorkerClient<M extends { [K in keyof M]: RequestSpec }> {
  request<K extends keyof M & string>(
    type: K,
    params: M[K]['params'],
    options?: RequestOptions,
  ): Promise<M[K]['result']>;
  /** Stops the worker at once and frees all its memory; pending requests reject with `cancelled`. */
  terminate(): void;
}

interface Pending {
  resolve(result: unknown): void;
  reject(error: RequestError): void;
  onProgress: ((progress: Progress) => void) | undefined;
}

/** The UI side of the protocol: typed requests as promises, progress callbacks, cancel and terminate. */
export function createClient<M extends { [K in keyof M]: RequestSpec }>(worker: WorkerLike): WorkerClient<M> {
  let nextId = 1;
  let terminated = false;
  const pending = new Map<number, Pending>();

  worker.addEventListener('message', (event: MessageEvent<WorkerMessage>) => receive(event.data));
  worker.addEventListener('error', (event: ErrorEvent) => {
    failAll('crashed', event.message || 'the worker crashed');
  });

  function receive(message: WorkerMessage): void {
    const entry = pending.get(message.id);
    if (!entry) {
      return;
    }
    switch (message.kind) {
      case 'progress':
        entry.onProgress?.({ phase: message.phase, done: message.done, total: message.total });
        break;
      case 'response':
        pending.delete(message.id);
        entry.resolve(message.result);
        break;
      case 'error':
        pending.delete(message.id);
        entry.reject(new RequestError(message.code, message.message));
        break;
    }
  }

  function failAll(code: ErrorCode, message: string): void {
    const entries = [...pending.values()];
    pending.clear();
    for (const entry of entries) {
      entry.reject(new RequestError(code, message));
    }
  }

  function send(message: ClientMessage, transfer: Transferable[] = []): void {
    worker.postMessage(message, transfer);
  }

  return {
    request(type, params, options = {}) {
      if (terminated) {
        return Promise.reject(new RequestError('cancelled', 'the worker was terminated'));
      }
      const id = nextId++;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve: resolve as (result: unknown) => void, reject, onProgress: options.onProgress });
        const message: ClientMessage =
          options.key === undefined
            ? { kind: 'request', id, type, params }
            : { kind: 'request', id, type, params, key: options.key };
        send(message, options.transfer);

        const { signal } = options;
        if (signal) {
          const cancel = () => {
            if (pending.has(id)) {
              send({ kind: 'cancel', target: id });
            }
          };
          if (signal.aborted) {
            cancel();
          } else {
            signal.addEventListener('abort', cancel, { once: true });
          }
        }
      });
    },

    terminate() {
      terminated = true;
      worker.terminate();
      failAll('cancelled', 'the worker was terminated');
    },
  };
}
