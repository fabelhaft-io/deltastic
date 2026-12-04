import { describe, expect, it } from 'vitest';
import { CancelledError, immediateContext } from '../model/task.ts';
import { diffSequences, type DiffBlock } from './sequence.ts';

/** Deterministic pseudo-random numbers (mulberry32), so failures are reproducible. */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomSequence(next: () => number, length: number, alphabet: number): number[] {
  return Array.from({ length }, () => Math.floor(next() * alphabet));
}

/** Length of the longest common subsequence, by dynamic programming (reference for small inputs). */
function lcsLength(a: number[], b: number[]): number {
  const row = new Array<number>(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    let diagonal = 0;
    for (let j = 1; j <= b.length; j++) {
      const above = row[j] as number;
      row[j] = a[i - 1] === b[j - 1] ? diagonal + 1 : Math.max(above, row[j - 1] as number);
      diagonal = above;
    }
  }
  return row[b.length] as number;
}

/** The blocks must cover both sequences in order, and equal blocks must really be equal. */
function expectValid(a: number[], b: number[], blocks: DiffBlock[]): number {
  let ia = 0;
  let ib = 0;
  let matched = 0;
  for (const block of blocks) {
    expect(block.aStart).toBe(ia);
    expect(block.bStart).toBe(ib);
    const lengthA = block.aEnd - block.aStart;
    const lengthB = block.bEnd - block.bStart;
    switch (block.kind) {
      case 'equal':
        expect(lengthA).toBe(lengthB);
        expect(a.slice(block.aStart, block.aEnd)).toEqual(b.slice(block.bStart, block.bEnd));
        matched += lengthA;
        break;
      case 'delete':
        expect(lengthA).toBeGreaterThan(0);
        expect(lengthB).toBe(0);
        break;
      case 'insert':
        expect(lengthA).toBe(0);
        expect(lengthB).toBeGreaterThan(0);
        break;
      case 'replace':
        expect(lengthA).toBeGreaterThan(0);
        expect(lengthB).toBeGreaterThan(0);
        break;
    }
    ia = block.aEnd;
    ib = block.bEnd;
  }
  expect(ia).toBe(a.length);
  expect(ib).toBe(b.length);
  // no two equal blocks in a row, no two non-equal blocks in a row
  for (let i = 1; i < blocks.length; i++) {
    expect((blocks[i - 1] as DiffBlock).kind === 'equal').not.toBe((blocks[i] as DiffBlock).kind === 'equal');
  }
  return matched;
}

const ctx = immediateContext();

describe('diffSequences', () => {
  it('handles empty and identical sequences', async () => {
    expect((await diffSequences([], [], ctx)).blocks).toEqual([]);
    expect((await diffSequences([1, 2], [1, 2], ctx)).blocks).toEqual([
      { kind: 'equal', aStart: 0, aEnd: 2, bStart: 0, bEnd: 2 },
    ]);
    expect((await diffSequences([1, 2], [], ctx)).blocks).toEqual([
      { kind: 'delete', aStart: 0, aEnd: 2, bStart: 0, bEnd: 0 },
    ]);
    expect((await diffSequences([], [3], ctx)).blocks).toEqual([
      { kind: 'insert', aStart: 0, aEnd: 0, bStart: 0, bEnd: 1 },
    ]);
  });

  it('finds a changed element in the middle', async () => {
    const { blocks, exact } = await diffSequences([1, 2, 3, 4, 5], [1, 2, 9, 4, 5], ctx);
    expect(exact).toBe(true);
    expect(blocks).toEqual([
      { kind: 'equal', aStart: 0, aEnd: 2, bStart: 0, bEnd: 2 },
      { kind: 'replace', aStart: 2, aEnd: 3, bStart: 2, bEnd: 3 },
      { kind: 'equal', aStart: 3, aEnd: 5, bStart: 3, bEnd: 5 },
    ]);
  });

  it('Myers alone produces a minimal edit script (checked against LCS)', async () => {
    const next = random(1);
    for (let round = 0; round < 400; round++) {
      const a = randomSequence(next, Math.floor(next() * 40), 1 + Math.floor(next() * 6));
      const b = randomSequence(next, Math.floor(next() * 40), 1 + Math.floor(next() * 6));
      const { blocks, exact } = await diffSequences(a, b, ctx, { anchors: false });
      expect(exact).toBe(true);
      expect(expectValid(a, b, blocks), `a=${a} b=${b}`).toBe(lcsLength(a, b));
    }
  });

  it('with anchors produces valid scripts on random input', async () => {
    const next = random(2);
    for (let round = 0; round < 400; round++) {
      const a = randomSequence(next, Math.floor(next() * 60), 1 + Math.floor(next() * 30));
      const b = randomSequence(next, Math.floor(next() * 60), 1 + Math.floor(next() * 30));
      const { blocks, exact } = await diffSequences(a, b, ctx);
      expect(exact).toBe(true);
      expectValid(a, b, blocks);
    }
  });

  it('keeps unique lines as anchors when a block moves (patience)', async () => {
    // a function moved below another: patience matches the unique lines instead of the braces
    const a = [10, 11, 99, 20, 21, 99];
    const b = [20, 21, 99, 10, 11, 99];
    const { blocks } = await diffSequences(a, b, ctx);
    expectValid(a, b, blocks);
  });

  it('falls back to a replace block when the work limit is hit, and says so', async () => {
    const next = random(3);
    const a = randomSequence(next, 2000, 4);
    const b = randomSequence(next, 2000, 4);
    const { blocks, exact } = await diffSequences(a, b, ctx, { anchors: false, workLimit: 1000 });
    expect(exact).toBe(false);
    expectValid(a, b, blocks);
  });

  it('handles large inputs with few changes quickly', async () => {
    const a = Array.from({ length: 200_000 }, (_, i) => i);
    const b = [...a];
    b[1000] = -1;
    b.splice(150_000, 0, -2, -3);
    const started = performance.now();
    const { blocks, exact } = await diffSequences(a, b, ctx);
    expect(performance.now() - started).toBeLessThan(2000);
    expect(exact).toBe(true);
    expect(blocks.filter((block) => block.kind !== 'equal')).toEqual([
      { kind: 'replace', aStart: 1000, aEnd: 1001, bStart: 1000, bEnd: 1001 },
      { kind: 'insert', aStart: 150_000, aEnd: 150_000, bStart: 150_000, bEnd: 150_002 },
    ]);
  });

  it('stops when cancelled', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(diffSequences([1, 2], [2, 1], immediateContext(controller.signal))).rejects.toThrow(CancelledError);
  });
});
