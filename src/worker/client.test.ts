import { describe, expect, it } from 'vitest';
import { createClient, RequestError, type Progress, type WorkerLike } from './client.ts';
import { createDispatcher, type Handlers } from './dispatcher.ts';
import { createHandlers } from './handlers.ts';
import { DEFAULT_TEXT_DIFF_OPTIONS } from '../core/diff/text/compare.ts';
import { DEFAULT_REFORMAT_SETTINGS } from '../core/reformat/prepare.ts';
import { DEFAULT_STRUCTURE_SETTINGS } from '../core/diff/tree/compare.ts';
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
  it('compares two files through the real handlers and pages through the result', async () => {
    const { client } = connect<DeltasticRequests>(createHandlers());
    const options = DEFAULT_TEXT_DIFF_OPTIONS;

    const result = await client.request('compare', {
      a: new Blob(['a\nb\nc\n']),
      b: new Blob(['a\nB\nc\n']),
      names: { a: 'a.txt', b: 'b.txt' },
      options,
      reformat: DEFAULT_REFORMAT_SETTINGS,
      structure: DEFAULT_STRUCTURE_SETTINGS,
    });
    expect(result).toMatchObject({ kind: 'text', summary: { stats: { modified: 1, changes: 1 } } });

    const layout = await client.request('layout', { mode: 'split', context: null, expanded: [] });
    expect(layout).toMatchObject({ totalRows: 3, changes: 1 });
    const { rows } = await client.request('rows', { layoutId: layout.layoutId, from: 0, count: 10 });
    expect(rows.map((row) => row.type === 'line' && row.kind)).toEqual(['equal', 'replace', 'equal']);

    // a newer layout makes requests for the old one stale
    await client.request('layout', { mode: 'unified', context: 3, expanded: [] });
    await expect(client.request('rows', { layoutId: layout.layoutId, from: 0, count: 1 })).rejects.toMatchObject({
      code: 'superseded',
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

  it('stops a crashed worker, says so once and rejects later requests instead of waiting for them', async () => {
    const worker = new LoopbackWorker(slowHandlers as unknown as Handlers<{ [key: string]: RequestSpec }>);
    const crashes: string[] = [];
    const client = createClient<SlowRequests>(worker as unknown as WorkerLike, {
      onCrash: (message) => crashes.push(message),
    });

    const request = client.request('slow', { chunks: 1_000 });
    worker.crash('out of memory');
    worker.crash('again');
    await expect(request).rejects.toMatchObject({ code: 'crashed' });
    expect(worker.terminated).toBe(true);
    expect(crashes).toEqual(['out of memory']);
    await expect(client.request('slow', { chunks: 1 })).rejects.toMatchObject({
      code: 'crashed',
      message: 'out of memory',
    });
  });
});
