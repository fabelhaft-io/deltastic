import { describe, expect, it } from 'vitest';
import { createClient, RequestError, type Progress, type WorkerLike } from './client.ts';
import { createDispatcher, type Handlers } from './dispatcher.ts';
import { handlers as deltasticHandlers } from './handlers.ts';
import type { ClientMessage, DeltasticRequests, RequestSpec } from './protocol.ts';

/** A worker stand-in that runs the real dispatcher in the same thread, with asynchronous delivery both ways. */
class LoopbackWorker extends EventTarget {
  terminated = false;
  private readonly dispatcher;

  constructor(handlers: Handlers<{ [key: string]: RequestSpec }>) {
    super();
    this.dispatcher = createDispatcher(
      handlers,
      (message) => {
        if (!this.terminated) {
          queueMicrotask(() => this.dispatchEvent(new MessageEvent('message', { data: message })));
        }
      },
      { budgetMs: 0 },
    );
  }

  postMessage(message: ClientMessage): void {
    queueMicrotask(() => this.dispatcher.receive(message));
  }

  terminate(): void {
    this.terminated = true;
  }

  crash(message: string): void {
    this.dispatchEvent(Object.assign(new Event('error'), { message }));
  }
}

type SlowRequests = { slow: { params: { chunks: number }; result: string } };

const slowHandlers: Handlers<SlowRequests> = {
  slow: {
    priority: 'work',
    async run({ chunks }, ctx) {
      for (let i = 0; i < chunks; i++) {
        ctx.progress('slow', i + 1, chunks);
        await ctx.checkpoint();
      }
      return 'finished';
    },
  },
};

function connect<M extends { [K in keyof M]: RequestSpec }>(handlers: Handlers<M>) {
  const worker = new LoopbackWorker(handlers as unknown as Handlers<{ [key: string]: RequestSpec }>);
  const client = createClient<M>(worker as unknown as WorkerLike);
  return { worker, client };
}

describe('client', () => {
  it('compares two files through the real handlers', async () => {
    const { client } = connect<DeltasticRequests>(deltasticHandlers);

    await expect(client.request('compare', { a: new Blob(['same']), b: new Blob(['same']) })).resolves.toEqual({
      sizeA: 4,
      sizeB: 4,
      identical: true,
      firstDifferenceAt: null,
    });
    await expect(client.request('compare', { a: new Blob(['same']), b: new Blob(['sane']) })).resolves.toMatchObject({
      identical: false,
      firstDifferenceAt: 2,
    });
  });

  it('passes progress to the request it belongs to', async () => {
    const { client } = connect<SlowRequests>(slowHandlers);
    const reports: Progress[] = [];

    await client.request('slow', { chunks: 3 }, { onProgress: (progress) => reports.push(progress) });
    expect(reports.at(0)).toEqual({ phase: 'slow', done: 1, total: 3 });
    expect(reports.at(-1)).toEqual({ phase: 'slow', done: 3, total: 3 });
  });

  it('cancels a request via its abort signal', async () => {
    const { client } = connect<SlowRequests>(slowHandlers);
    const controller = new AbortController();

    const request = client.request('slow', { chunks: 1_000 }, { signal: controller.signal });
    controller.abort();
    await expect(request).rejects.toMatchObject({ code: 'cancelled' });
  });

  it('rejects pending and later requests once terminated', async () => {
    const { worker, client } = connect<SlowRequests>(slowHandlers);

    const request = client.request('slow', { chunks: 1_000 });
    client.terminate();
    await expect(request).rejects.toMatchObject({ code: 'cancelled' });
    await expect(client.request('slow', { chunks: 1 })).rejects.toBeInstanceOf(RequestError);
    expect(worker.terminated).toBe(true);
  });

  it('rejects pending requests when the worker crashes', async () => {
    const { worker, client } = connect<SlowRequests>(slowHandlers);

    const request = client.request('slow', { chunks: 1_000 });
    worker.crash('out of memory');
    await expect(request).rejects.toMatchObject({ code: 'crashed', message: 'out of memory' });
  });
});
