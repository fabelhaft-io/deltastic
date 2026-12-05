import { describe, expect, it } from 'vitest';
import { MemoryLines } from '../../formats/text/source.ts';
import { immediateContext } from '../../model/task.ts';
import type { DiffBlock } from '../sequence.ts';
import { statsOf } from './compare.ts';
import {
  Line,
  PAIRING_BUDGET,
  pairSimilarLines,
  similarity,
  SIMILAR,
  SPLIT_MAX,
  type PairingBudget,
} from './pairing.ts';

const alike = (a: string, b: string) => similarity(new Line(a), new Line(b));

const describeBlocks = (blocks: DiffBlock[]) =>
  blocks.map((x) => `${x.kind} ${x.aStart}-${x.aEnd} ${x.bStart}-${x.bEnd}`);

/** One replaced block of all lines of `a` and `b`, paired. */
async function pair(
  a: string[],
  b: string[],
  ctx = immediateContext(),
  budget: PairingBudget = PAIRING_BUDGET,
): Promise<string[]> {
  const block: DiffBlock = { kind: 'replace', aStart: 0, aEnd: a.length, bStart: 0, bEnd: b.length };
  return describeBlocks(await pairSimilarLines([block], new MemoryLines(a), new MemoryLines(b), ctx, budget));
}

/** `count` modified lines from `a`, `b` on, one block each. */
const pairs = (a: number, b: number, count: number) =>
  Array.from({ length: count }, (_, k) => `replace ${a + k}-${a + k + 1} ${b + k}-${b + k + 1}`);

/** Random lines of `length` characters (a fixed seed): unrelated to each other. */
function randomLines(count: number, length: number, seed: number): string[] {
  const random = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  return Array.from({ length: count }, () =>
    Array.from({ length }, () => alphabet[Math.floor(random() * alphabet.length)]).join(''),
  );
}

describe('similarity of lines', () => {
  it('is high for edited lines and low for unrelated ones', () => {
    expect(alike('"price": 9.99,', '"price": 10.49,')).toBeGreaterThanOrEqual(SIMILAR);
    expect(alike('timeout = 30', 'timeout = 60')).toBeGreaterThanOrEqual(SIMILAR);
    expect(alike('"title": "Die Sterne",', '"author": "Max Muster",')).toBeLessThan(SIMILAR);
    expect(alike('{"sku": "P-1", "name": "Kit"}', '        "isbn": "978-3",')).toBeLessThan(SIMILAR);
  });

  it('ignores indentation and case', () => {
    expect(alike('    same text', 'same text\t')).toBe(1);
    expect(alike('Hello World', 'hello world')).toBe(1);
    // indentation alone doesn't make lines alike
    expect(alike('        "name": "Kit 8",', '        "price": 10,')).toBeLessThan(SIMILAR);
  });

  it('compares lines without character pairs as text', () => {
    expect(alike('', '  ')).toBe(1);
    expect(alike('a', 'A')).toBe(1);
    expect(alike('a', 'b')).toBe(0);
    expect(alike('a', 'ab')).toBe(0);
  });
});

describe('pairing the lines of replaced blocks', () => {
  it('keeps edited lines paired, each a change of its own', async () => {
    expect(await pair(['price = 1', 'name = a'], ['price = 2', 'name = b'])).toEqual([
      'replace 0-1 0-1',
      'replace 1-2 1-2',
    ]);
  });

  it('keeps a single changed line paired, however different', async () => {
    expect(await pair(['9.99'], ['10.49'])).toEqual(['replace 0-1 0-1']);
  });

  it('removes and adds unrelated lines', async () => {
    expect(await pair(['alpha beta', 'gamma delta'], ['1234', '5678', '9012'])).toEqual([
      'delete 0-2 0-0',
      'insert 2-2 0-3',
    ]);
  });

  it('aligns by similarity: a line inserted first does not shift the pairs', async () => {
    expect(await pair(['price = 1', 'name = a'], ['# a new comment', 'price = 2', 'name = b'])).toEqual([
      'insert 0-0 0-1',
      'replace 0-1 1-2',
      'replace 1-2 2-3',
    ]);
    expect(await pair(['price = 1', 'old line here', 'name = a'], ['price = 2', 'name = b'])).toEqual([
      'replace 0-1 0-1',
      'delete 1-2 1-1',
      'replace 2-3 1-2',
    ]);
  });

  it('judges large blocks as a whole from a sample', async () => {
    const records = (n: number, value: string) => Array.from({ length: n }, (_, i) => `record ${i}: ${value}`);
    const numbers = (n: number) => Array.from({ length: n }, (_, i) => String(i * 7919));
    // alike: paired by position, the lines left over added
    expect(await pair(records(300, 'old'), records(400, 'new'))).toEqual([
      ...pairs(0, 0, 300),
      'insert 300-300 300-400',
    ]);
    const unrelated = await pair(records(300, 'old'), numbers(4000));
    expect(unrelated).toEqual(['delete 0-300 0-0', 'insert 300-300 0-4000']);
  });

  it('keeps a block of more pairs than are split as one block', async () => {
    const records = (n: number, value: string) => Array.from({ length: n }, (_, i) => `record ${i}: ${value}`);
    const limit = SPLIT_MAX;
    expect(await pair(records(limit, 'old'), records(limit, 'new'))).toHaveLength(limit);
    expect(await pair(records(limit + 1, 'old'), records(limit + 2, 'new'))).toEqual([
      `replace 0-${limit + 1} 0-${limit + 2}`,
    ]);
  });

  it('leaves other blocks as they are, and the stats count what is paired', async () => {
    const a = ['same', 'alpha beta', 'gamma delta', 'end'];
    const b = ['same', '1234', 'end', 'more'];
    const blocks: DiffBlock[] = [
      { kind: 'equal', aStart: 0, aEnd: 1, bStart: 0, bEnd: 1 },
      { kind: 'replace', aStart: 1, aEnd: 3, bStart: 1, bEnd: 2 },
      { kind: 'equal', aStart: 3, aEnd: 4, bStart: 2, bEnd: 3 },
      { kind: 'insert', aStart: 4, aEnd: 4, bStart: 3, bEnd: 4 },
    ];
    const paired = await pairSimilarLines(blocks, new MemoryLines(a), new MemoryLines(b), immediateContext());
    expect(statsOf(paired)).toEqual({ added: 2, removed: 2, modified: 0, changes: 3 });
  });

  it('reads the lines in as many calls as the source needs', async () => {
    /** Lines in memory, but at most two per `lines` call - as index mode clips reads of long lines. */
    class Clipped extends MemoryLines {
      override lines(from: number, to: number): Promise<readonly string[]> {
        return super.lines(from, Math.min(to, from + 2));
      }
    }
    const a = ['same', 'price = 1', 'old line here', 'name = a', 'same', 'alpha beta', 'gamma delta', 'end'];
    const b = ['same', 'price = 2', 'name = b', 'same', '# comment', 'alpha beta!', 'gamma delta!', 'end'];
    const blocks: DiffBlock[] = [
      { kind: 'equal', aStart: 0, aEnd: 1, bStart: 0, bEnd: 1 },
      { kind: 'replace', aStart: 1, aEnd: 4, bStart: 1, bEnd: 3 },
      { kind: 'equal', aStart: 4, aEnd: 5, bStart: 3, bEnd: 4 },
      { kind: 'replace', aStart: 5, aEnd: 7, bStart: 4, bEnd: 7 },
      { kind: 'equal', aStart: 7, aEnd: 8, bStart: 7, bEnd: 8 },
    ];
    const ctx = immediateContext();
    const inMemory = await pairSimilarLines(blocks, new MemoryLines(a), new MemoryLines(b), ctx);
    expect(await pairSimilarLines(blocks, new Clipped(a), new Clipped(b), ctx)).toEqual(inMemory);
    expect(describeBlocks(inMemory)).toContain('insert 5-5 4-5');
  });
});

describe('the work budget of pairing', () => {
  // 49 random lines; B has a new first line and the others edited in the middle: aligned, the edited lines pair up
  const a = randomLines(49, 200, 1);
  const b = [...randomLines(1, 200, 2), ...a.map((line) => `${line.slice(0, 100)}X${line.slice(101)}`)];
  const aligned = ['insert 0-0 0-1', ...pairs(0, 1, 49)];

  it('aligns while there is work left, and checkpoints by work done, also inside a block', async () => {
    let checkpoints = 0;
    const ctx = { ...immediateContext(), checkpoint: () => (checkpoints++, Promise.resolve()) };
    expect(await pair(a, b, ctx)).toEqual(aligned);
    // ~2 M steps for one block of 49 x 50 lines of 200 characters
    expect(checkpoints).toBeGreaterThanOrEqual(3);
  });

  it('judges a block once the work for aligning runs out, even in the middle of it', async () => {
    // paired by position, the lines are unrelated (B is shifted by one)
    expect(await pair(a, b, immediateContext(), { align: 100_000, total: 1e9 })).toEqual([
      'delete 0-49 0-0',
      'insert 49-49 0-50',
    ]);
  });

  it('pairs the lines of the remaining blocks by position once all work is used up', async () => {
    expect(await pair(a, b, immediateContext(), { align: 0, total: 0 })).toEqual([
      ...pairs(0, 0, 49),
      'insert 49-49 49-50',
    ]);
    expect(
      await pair(['price = 1', 'name = a'], ['# new', 'price = 2', 'name = b'], immediateContext(), {
        align: 0,
        total: 0,
      }),
    ).toEqual(['replace 0-1 0-1', 'replace 1-2 1-2', 'insert 2-2 2-3']);
  });

  it('profiles only the ends of a long line, as a copy', () => {
    const line = new Line(`  ${'A'.repeat(3000)}middle${'B'.repeat(3000)}  `);
    expect(line.text).toBe('a'.repeat(500) + 'b'.repeat(500));
  });
});
