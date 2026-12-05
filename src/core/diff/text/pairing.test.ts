import { describe, expect, it } from 'vitest';
import { MemoryLines } from '../../formats/text/source.ts';
import { immediateContext } from '../../model/task.ts';
import type { DiffBlock } from '../sequence.ts';
import { statsOf } from './compare.ts';
import { Line, pairSimilarLines, similarity, SIMILAR } from './pairing.ts';

const alike = (a: string, b: string) => similarity(new Line(a), new Line(b));

/** One replaced block of all lines of `a` and `b`, paired. */
async function pair(a: string[], b: string[]): Promise<string[]> {
  const block: DiffBlock = { kind: 'replace', aStart: 0, aEnd: a.length, bStart: 0, bEnd: b.length };
  const blocks = await pairSimilarLines([block], new MemoryLines(a), new MemoryLines(b), immediateContext());
  return blocks.map((x) => `${x.kind} ${x.aStart}-${x.aEnd} ${x.bStart}-${x.bEnd}`);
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
  it('keeps edited lines paired', async () => {
    expect(await pair(['price = 1', 'name = a'], ['price = 2', 'name = b'])).toEqual(['replace 0-2 0-2']);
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
      'replace 0-2 1-3',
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
    expect(await pair(records(300, 'old'), records(400, 'new'))).toEqual(['replace 0-300 0-400']);
    const unrelated = await pair(records(300, 'old'), numbers(4000));
    expect(unrelated).toEqual(['delete 0-300 0-0', 'insert 300-300 0-4000']);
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
});
