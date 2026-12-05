import { describe, expect, it } from 'vitest';
import { BudgetError, TreeBudget } from '../../model/budget.ts';
import { immediateContext } from '../../model/task.ts';
import { compareTreeFiles, DEFAULT_STRUCTURE_SETTINGS, type TreeFormat } from './compare.ts';

const json = { a: 'json', b: 'json' } as const;
const xml = { a: 'xml', b: 'xml' } as const;

/** Compares with a budget of `limit` units, a change costing `changeUnits`. */
function compare(
  a: BlobPart,
  b: BlobPart,
  limit: number,
  changeUnits = 5,
  formats: { a: TreeFormat; b: TreeFormat } = json,
) {
  return compareTreeFiles(
    new Blob([a]),
    new Blob([b]),
    formats,
    DEFAULT_STRUCTURE_SETTINGS,
    immediateContext(),
    new TreeBudget(limit, changeUnits),
  );
}

async function overBudget(promise: Promise<unknown>): Promise<BudgetError['what'] | null> {
  try {
    await promise;
    return null;
  } catch (error) {
    if (error instanceof BudgetError) {
      return error.what;
    }
    throw error;
  }
}

describe('the budget of a structural comparison', () => {
  // 4 values per side (the object, the array, two numbers); one change
  const a = '{"list": [1, 2]}';
  const b = '{"list": [1, 3]}';

  it('takes one unit per value of both sides and some per change', async () => {
    expect(await overBudget(compare(a, b, 8 + 5))).toBeNull();
    expect(await overBudget(compare(a, b, 8 + 4))).toBe('changes');
    expect(await overBudget(compare(a, b, 7))).toBe('values');
    expect(await overBudget(compare(a, a, 8))).toBeNull();
  });

  it('counts the elements and attributes of XML', async () => {
    // per side: <r>, <p>, @id - 3 units
    const doc = '<r><p id="1">x</p></r>';
    expect(await overBudget(compare(doc, doc, 6, 5, xml))).toBeNull();
    expect(await overBudget(compare(doc, doc, 5, 5, xml))).toBe('values');
  });

  it('starts over with the budget when a file is read again as windows-1252', async () => {
    // invalid UTF-8 after the first 1 MiB chunk: the parser has taken values when the decoder gives up
    const count = 600_000;
    const text = new Blob(['[', '1,'.repeat(count), new Uint8Array([0x22, 0xe9, 0x22]), ']']);
    const values = 1 + count + 1;
    const result = await compareTreeFiles(
      text,
      text,
      json,
      DEFAULT_STRUCTURE_SETTINGS,
      immediateContext(),
      new TreeBudget(2 * values, 5),
    );
    expect(result?.summary).toMatchObject({ changes: 0, a: { encoding: 'windows-1252', nodes: values } });
  });
});
