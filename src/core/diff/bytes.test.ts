import { describe, expect, it } from 'vitest';
import { CancelledError, immediateContext, type TaskContext } from '../model/task.ts';
import { compareBytes, sameBytes } from './bytes.ts';

const blob = (text: string) => new Blob([text]);

describe('compareBytes', () => {
  it('reports identical files', async () => {
    const result = await compareBytes(blob('hello world'), blob('hello world'), immediateContext(), 4);
    expect(result).toEqual({ sizeA: 11, sizeB: 11, identical: true, firstDifferenceAt: null });
  });

  it('reports two empty files as identical', async () => {
    const result = await compareBytes(blob(''), blob(''), immediateContext());
    expect(result).toEqual({ sizeA: 0, sizeB: 0, identical: true, firstDifferenceAt: null });
  });

  it('finds the first difference, also across chunk boundaries', async () => {
    for (const chunkSize of [1, 3, 4, 5, 64]) {
      const result = await compareBytes(blob('abcdefgh'), blob('abcdXfgh'), immediateContext(), chunkSize);
      expect(result.identical).toBe(false);
      expect(result.firstDifferenceAt).toBe(4);
    }
  });

  it('reports a prefix as different at the end of the shorter file', async () => {
    const result = await compareBytes(blob('abc'), blob('abcdef'), immediateContext(), 2);
    expect(result).toEqual({ sizeA: 3, sizeB: 6, identical: false, firstDifferenceAt: 3 });
  });

  it('reports progress per chunk and checkpoints between chunks', async () => {
    const progress: number[] = [];
    let checkpoints = 0;
    const ctx: TaskContext = {
      signal: new AbortController().signal,
      checkpoint: async () => {
        checkpoints++;
      },
      progress: (_phase, done) => progress.push(done),
    };
    await compareBytes(blob('0123456789'), blob('0123456789'), ctx, 4);
    expect(progress).toEqual([0, 4, 8, 10]);
    expect(checkpoints).toBe(3);
  });

  it('stops when cancelled', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(compareBytes(blob('abcdef'), blob('abcdef'), immediateContext(controller.signal), 2)).rejects.toThrow(
      CancelledError,
    );
  });
});

describe('sameBytes', () => {
  it('reads files of the same size, and not files of different sizes', async () => {
    const reads: string[] = [];
    const ctx: TaskContext = { ...immediateContext(), progress: (phase) => reads.push(phase) };
    expect(await sameBytes(blob('abc'), blob('abc'), ctx)).toBe(true);
    expect(await sameBytes(blob('abc'), blob('abd'), ctx)).toBe(false);
    expect(reads).toContain('bytes');
    reads.length = 0;
    expect(await sameBytes(blob('abc'), blob('abcd'), ctx)).toBe(false);
    expect(reads).toEqual([]);
  });
});
