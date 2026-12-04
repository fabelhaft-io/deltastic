import { describe, expect, it, vi } from 'vitest';
import { createDispatcher, type DispatcherOptions, type Handlers } from './dispatcher.ts';
import { withTransfer, type ClientMessage, type WorkerMessage } from './protocol.ts';

type TestRequests = {
  work: { params: { chunks: number; chunkMs: number }; result: string };
  page: { params: { n: number }; result: number };
  buffer: { params: null; result: ArrayBuffer };
  boom: { params: null; result: never };
};

function busy(ms: number): void {
  const end = performance.now() + ms;
  while (performance.now() < end) {
    // simulates a chunk of synchronous diff work
  }
}

const handlers: Handlers<TestRequests> = {
  work: {
    priority: 'work',
    async run({ chunks, chunkMs }, ctx) {
      for (let i = 0; i < chunks; i++) {
        busy(chunkMs);
        ctx.progress('work', i + 1, chunks);
        await ctx.checkpoint();
      }
      return 'done';
    },
  },
  page: { priority: 'page', run: ({ n }) => n * 2 },
  buffer: { priority: 'page', run: () => withTransfer(new ArrayBuffer(8), []) },
  boom: {
    priority: 'work',
    run: () => {
      throw new Error('kaputt');
    },
  },
};

function setup(options: DispatcherOptions = {}) {
  const messages: WorkerMessage[] = [];
  const dispatcher = createDispatcher(handlers, (message) => messages.push(message), { budgetMs: 0, ...options });
  let nextId = 1;

  function send<K extends keyof TestRequests>(type: K, params: TestRequests[K]['params'], key?: string): number {
    const id = nextId++;
    const message: ClientMessage =
      key === undefined ? { kind: 'request', id, type, params } : { kind: 'request', id, type, params, key };
    dispatcher.receive(message);
    return id;
  }

  const final = (id: number) => messages.find((m) => m.id === id && m.kind !== 'progress');
  const settled = (id: number) =>
    vi.waitFor(() => {
      const message = final(id);
      if (!message) {
        throw new Error(`request ${id} still pending`);
      }
      return message;
    });
  /** ids of all responses / errors, in the order they were posted */
  const order = () => messages.filter((m) => m.kind !== 'progress').map((m) => m.id);
  const progress = (id: number) =>
    messages.filter((m) => m.id === id && m.kind === 'progress').map((m) => (m.kind === 'progress' ? m.done : -1));

  return { dispatcher, messages, send, settled, order, progress };
}

describe('dispatcher', () => {
  it('answers a page request while long-running work is in progress', async () => {
    const { send, settled, order } = setup();
    const work = send('work', { chunks: 30, chunkMs: 1 });
    const page = send('page', { n: 21 });

    await settled(work);
    expect(order()).toEqual([page, work]);
    expect(await settled(page)).toEqual({ kind: 'response', id: page, result: 42 });
    expect(await settled(work)).toEqual({ kind: 'response', id: work, result: 'done' });
  });

  it('answers page requests when nothing else is running', async () => {
    const { send, settled } = setup();
    const page = send('page', { n: 5 });
    expect(await settled(page)).toEqual({ kind: 'response', id: page, result: 10 });
  });

  it('does not yield before the time budget is used up', async () => {
    const { send, settled, order } = setup({ budgetMs: 60_000 });
    const work = send('work', { chunks: 5, chunkMs: 1 });
    const page = send('page', { n: 1 });

    await settled(page);
    expect(order()).toEqual([work, page]);
  });

  it('replaces waiting requests with the same key by the newest one', async () => {
    const { send, settled } = setup();
    send('work', { chunks: 30, chunkMs: 1 });
    const first = send('page', { n: 1 }, 'lines:a');
    const second = send('page', { n: 2 }, 'lines:a');
    const other = send('page', { n: 3 }, 'lines:b');
    const newest = send('page', { n: 4 }, 'lines:a');

    expect(await settled(first)).toMatchObject({ kind: 'error', code: 'superseded' });
    expect(await settled(second)).toMatchObject({ kind: 'error', code: 'superseded' });
    expect(await settled(other)).toEqual({ kind: 'response', id: other, result: 6 });
    expect(await settled(newest)).toEqual({ kind: 'response', id: newest, result: 8 });
  });

  it('cancels running work at its next checkpoint', async () => {
    const { dispatcher, send, settled } = setup();
    const work = send('work', { chunks: 10_000, chunkMs: 1 });
    dispatcher.receive({ kind: 'cancel', target: work });

    expect(await settled(work)).toMatchObject({ kind: 'error', code: 'cancelled' });
  });

  it('cancels a waiting page request without running it', async () => {
    const { dispatcher, send, settled, messages } = setup();
    const work = send('work', { chunks: 5, chunkMs: 1 });
    const page = send('page', { n: 1 });
    dispatcher.receive({ kind: 'cancel', target: page });

    expect(await settled(page)).toMatchObject({ kind: 'error', code: 'cancelled' });
    await settled(work);
    expect(messages.filter((m) => m.id === page)).toHaveLength(1);
  });

  it('reports failing handlers and unknown request types', async () => {
    const { dispatcher, send, settled } = setup();
    const boom = send('boom', null);
    dispatcher.receive({ kind: 'request', id: 99, type: 'nope', params: null });

    expect(await settled(boom)).toEqual({ kind: 'error', id: boom, code: 'failed', message: 'kaputt' });
    expect(await settled(99)).toMatchObject({ kind: 'error', code: 'failed', message: 'unknown request type "nope"' });
  });

  it('throttles progress but always sends the first and the final report', async () => {
    const { send, settled, progress } = setup({ now: () => 0 });
    const work = send('work', { chunks: 20, chunkMs: 0 });

    await settled(work);
    expect(progress(work)).toEqual([1, 20]);
  });

  it('unwraps transferable results', async () => {
    const { send, settled } = setup();
    const id = send('buffer', null);
    const message = await settled(id);
    expect(message.kind === 'response' && message.result).toBeInstanceOf(ArrayBuffer);
  });
});
