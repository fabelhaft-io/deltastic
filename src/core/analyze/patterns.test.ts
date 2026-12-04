import { describe, expect, it } from 'vitest';
import { diffTrees } from '../diff/tree/diff.ts';
import { parseJson } from '../formats/json/parse.ts';
import { immediateContext } from '../model/task.ts';
import { DEFAULT_TREE_DIFF_OPTIONS, type TreeDiffOptions } from '../normalize/tree.ts';
import { parseXmlPair } from '../formats/xml/parse.ts';
import { analyzePatterns, formatPercent } from './patterns.ts';

async function analyze(a: unknown, b: unknown, options: Partial<TreeDiffOptions> = {}) {
  const rootA = parseJson(JSON.stringify(a));
  const rootB = parseJson(JSON.stringify(b));
  const diff = await diffTrees(rootA, rootB, { ...DEFAULT_TREE_DIFF_OPTIONS, ...options }, immediateContext());
  return { diff, analysis: analyzePatterns(diff, rootA, rootB) };
}

const round2 = (value: number) => Math.round(value * 100) / 100;

describe('change patterns', () => {
  it('turns 5,000 prices +5 % into one group', async () => {
    const items = Array.from({ length: 5000 }, (_, i) => ({ id: i, name: `item ${i}`, price: round2(1 + i * 0.37) }));
    const raised = items.map((item) => ({ ...item, price: round2(item.price * 1.05) }));
    const { analysis } = await analyze({ items }, { items: raised });
    const changedPrices = raised.filter((item, i) => item.price !== items[i]?.price).length;
    expect(analysis.groups).toHaveLength(1);
    const [group] = analysis.groups;
    expect(group).toMatchObject({ kind: 'changed', pointer: '/items/*/price', display: '$.items[*].price' });
    expect(group?.count).toBe(changedPrices);
    expect(group?.summary).toBe(`${changedPrices.toLocaleString('en')} changed: all +5.0 %`);
    expect(analysis.members[0]).toHaveLength(changedPrices);
  });

  it('finds shifts, and the exceptions', async () => {
    const a = Array.from({ length: 10 }, (_, i) => ({ stock: i * 10 }));
    const b = a.map((row, i) => ({ stock: i === 3 ? 999 : row.stock + 5 }));
    const { analysis } = await analyze(a, b);
    expect(analysis.groups[0]?.summary).toBe('10 changed: +5 (9 of 10)');
  });

  it('finds value mappings and type changes', async () => {
    const a = Array.from({ length: 6 }, (_, i) => ({ currency: i < 4 ? 'EUR' : 'GBP', code: i, flag: true }));
    const b = a.map((row, i) => ({
      currency: i < 4 ? 'USD' : 'CHF',
      code: String(row.code),
      flag: i < 2 ? null : true,
    }));
    const { analysis } = await analyze(a, b);
    const summaries = analysis.groups.map((group) => group.summary);
    expect(summaries).toEqual([
      '6 changed: all "EUR" → "USD" (×4), "GBP" → "CHF" (×2)',
      '6 changed: all number → string (same value)',
      '2 changed: all set to null',
    ]);
  });

  it('groups added and removed members with repeated values', async () => {
    const a = Array.from({ length: 4 }, (_, i) => ({ id: i, legacy: 'x' }));
    const b = a.map(({ id }) => ({ id, active: false }));
    const { analysis } = await analyze(a, b);
    expect(analysis.groups.map((group) => group.summary)).toEqual(['4 added: all false', '4 removed: all "x"']);
    expect(analysis.groups.map((group) => group.display)).toEqual(['$[*].active', '$[*].legacy']);
  });

  it('keeps numeric object keys as keys, and moves as their own group', async () => {
    const { analysis } = await analyze(
      { years: { '2024': 1, '2025': 2 }, rows: [{ id: 1 }, { id: 2 }] },
      { years: { '2024': 2, '2025': 3 }, rows: [{ id: 2 }, { id: 1 }] },
      { arrays: [{ path: '/rows', mode: 'key', key: 'id' }] },
    );
    expect(analysis.groups.map((group) => `${group.display} ${group.summary}`)).toEqual([
      '$.years["2024"] 1 changed',
      '$.years["2025"] 1 changed',
      '$.rows[*] 1 moved',
    ]);
  });

  it('reads numbers written as strings (XML), and paths like XPath', async () => {
    const [rootA, rootB] = parseXmlPair(
      `<shop>${[10, 20, 30].map((p, i) => `<item id="${i}" price="${p.toFixed(2)}"/>`).join('')}</shop>`,
      `<shop>${[10, 20, 30].map((p, i) => `<item id="${i}" price="${(p * 1.1).toFixed(2)}"/>`).join('')}</shop>`,
    );
    const diff = await diffTrees(rootA, rootB, DEFAULT_TREE_DIFF_OPTIONS, immediateContext());
    const [group] = analyzePatterns(diff, rootA, rootB, 'xml').groups;
    expect(group).toMatchObject({ display: '/shop/item[*]/@price', summary: '3 changed: all +10.0 %' });
  });

  it('formats percentages', () => {
    expect(formatPercent(1.05)).toBe('+5.0 %');
    expect(formatPercent(0.9)).toBe('-10.0 %');
    expect(formatPercent(1.0125)).toBe('+1.25 %');
  });
});
