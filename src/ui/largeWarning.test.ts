import { describe, expect, it } from 'vitest';
import { DEFAULT_TEXT_DIFF_OPTIONS } from '../core/diff/text/compare.ts';
import { DEFAULT_STRUCTURE_SETTINGS } from '../core/diff/tree/compare.ts';
import { DEFAULT_REFORMAT_SETTINGS } from '../core/reformat/prepare.ts';
import { largeWarning } from './largeWarning.ts';
import type { CompareSettings } from './useComparison.ts';

const MB = 1_000_000;
const defaults: CompareSettings = {
  options: DEFAULT_TEXT_DIFF_OPTIONS,
  reformat: DEFAULT_REFORMAT_SETTINGS,
  structure: DEFAULT_STRUCTURE_SETTINGS,
};
const asText: CompareSettings = {
  ...defaults,
  reformat: { ...DEFAULT_REFORMAT_SETTINGS, mode: 'off' },
  structure: { ...DEFAULT_STRUCTURE_SETTINGS, enabled: false },
};

const warn = (nameA: string, nameB: string, size: number, settings = defaults) =>
  largeWarning({ name: nameA, size }, { name: nameB, size: 1000 }, settings);

const MEMORY = 'needs a lot of memory.';
const INDEX = 'they are compared from an index of their lines, so they never have to fit into memory.';
const EITHER = 'As plain text they are compared from an index';

describe('largeWarning', () => {
  it('stays quiet below the soft limit and above the hard limit', () => {
    expect(warn('a.txt', 'b.txt', 25 * MB)).toBeNull();
    expect(warn('a.txt', 'b.txt', 1300 * MB)).toBeNull();
    expect(warn('a.xlsx', 'b.xlsx', 10 * MB)).toBeNull();
    expect(warn('a.txt', 'b.txt', 26 * MB)).toBe(
      `These files are large (26 MB and 1 KB). Comparing them may take a while and ${MEMORY}`,
    );
  });

  it('says tables and trees are held in memory, also above the index limit', () => {
    expect(warn('a.csv', 'b.csv', 80 * MB)).toContain(MEMORY);
    expect(warn('a.tsv', 'b.tsv', 80 * MB)).toContain(MEMORY);
    expect(warn('a.json', 'b.json5', 300 * MB)).toContain(MEMORY);
    expect(warn('a.xml', 'b.xml', 80 * MB)).toContain(MEMORY);
    expect(warn('a.xlsx', 'b.xlsx', 20 * MB)).toContain(MEMORY);
    // a format chosen under Reformat decides for the structure too
    const forced = { ...defaults, reformat: { ...DEFAULT_REFORMAT_SETTINGS, format: 'csv' as const } };
    expect(warn('a.txt', 'b.txt', 80 * MB, forced)).toContain(MEMORY);
    // pretty-printed lines are held in memory
    const pretty = { ...asText, reformat: { ...DEFAULT_REFORMAT_SETTINGS, mode: 'pretty' as const } };
    expect(warn('a.json', 'b.json', 80 * MB, pretty)).toContain(MEMORY);
  });

  it('says text above the index limit is compared from an index', () => {
    expect(warn('a.txt', 'b.txt', 80 * MB, asText)).toContain(INDEX);
    expect(warn('a.csv', 'b.csv', 80 * MB, asText)).toContain(INDEX);
    // too large for a table and for Reformat
    expect(warn('a.csv', 'b.csv', 160 * MB, { ...defaults, reformat: asText.reformat })).toContain(INDEX);
    expect(warn('a.json', 'b.json', 500 * MB)).toContain(INDEX);
    // different formats: neither a tree nor reformatted
    expect(warn('a.json', 'b.xml', 80 * MB)).toContain(INDEX);
  });

  it('says both where only the content decides', () => {
    // no extension that says what they are: the worker may still find JSON, XML or CSV in them
    expect(warn('pasted text (A)', 'pasted text (B)', 80 * MB)).toContain(EITHER);
    expect(warn('a.log', 'b.log', 80 * MB)).toContain(EITHER);
    // too large for a table, but maybe minified enough to reformat
    expect(warn('a.csv', 'b.csv', 120 * MB)).toContain(EITHER);
  });
});
