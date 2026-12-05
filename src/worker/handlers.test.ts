import { describe, expect, it } from 'vitest';
import { DEFAULT_TEXT_DIFF_OPTIONS } from '../core/diff/text/compare.ts';
import { DEFAULT_REFORMAT_SETTINGS } from '../core/reformat/prepare.ts';
import { DEFAULT_STRUCTURE_SETTINGS } from '../core/diff/tree/compare.ts';
import { immediateContext } from '../core/model/task.ts';
import { createHandlers } from './handlers.ts';
import { StaleError, unwrapTransfer, type WithTransfer } from './protocol.ts';
import { LIMITS } from '../core/limits.ts';
import { writeWorkbook } from '../core/formats/xlsx/write.ts';

const ctx = immediateContext();
const settings = {
  names: { a: 'a.txt', b: 'b.txt' },
  options: DEFAULT_TEXT_DIFF_OPTIONS,
  reformat: DEFAULT_REFORMAT_SETTINGS,
  structure: DEFAULT_STRUCTURE_SETTINGS,
};

describe('handlers', () => {
  it('compares binary files byte by byte', async () => {
    const handlers = createHandlers();
    const binary = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01])]);
    const result = await handlers.compare.run({ a: binary, b: new Blob(['text']), ...settings }, ctx);
    expect(result).toMatchObject({
      kind: 'bytes',
      reason: 'binary',
      bytes: { identical: false, firstDifferenceAt: 0 },
    });
  });

  it('needs a comparison before a layout, and a current layout for rows', async () => {
    const handlers = createHandlers();
    expect(() => handlers.layout.run({ mode: 'split', context: 3, expanded: [] }, ctx)).toThrow('no text comparison');

    await handlers.compare.run({ a: new Blob(['x\n']), b: new Blob(['y\n']), ...settings }, ctx);
    const first = unwrapTransfer(await handlers.layout.run({ mode: 'split', context: 3, expanded: [] }, ctx)).value;
    await handlers.layout.run({ mode: 'split', context: null, expanded: [] }, ctx);
    await expect(async () => handlers.rows.run({ layoutId: first.layoutId, from: 0, count: 5 }, ctx)).rejects.toThrow(
      StaleError,
    );
  });

  it('searches, locates hits in folds and drops replaced searches', async () => {
    const handlers = createHandlers();
    const lines = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`);
    const changed = lines.map((line, i) => (i === 24 ? 'line twenty-five' : line));
    await handlers.compare.run(
      { a: new Blob([lines.join('\n')]), b: new Blob([changed.join('\n')]), ...settings },
      ctx,
    );
    const layout = unwrapTransfer(await handlers.layout.run({ mode: 'split', context: 3, expanded: [] }, ctx)).value;

    const old = unwrapTransfer(await handlers.search.run({ query: 'line 2', caseSensitive: true }, ctx)).value;
    const info = unwrapTransfer(await handlers.search.run({ query: 'line 3', caseSensitive: true }, ctx)).value;
    // line 3 and line 30: line 3 is folded away
    expect(info.total).toBe(2);
    const hit = unwrapTransfer(
      await handlers.searchHit.run({ layoutId: layout.layoutId, searchId: info.searchId, target: { index: 0 } }, ctx),
    ).value;
    expect(hit).toMatchObject({ index: 0, total: 2, side: 'both', a: 2, b: 2, row: 0, folded: 0 });

    const fromEnd = unwrapTransfer(
      await handlers.searchHit.run(
        { layoutId: layout.layoutId, searchId: info.searchId, target: { row: 1000, direction: 'previous' } },
        ctx,
      ),
    ).value;
    expect(fromEnd).toMatchObject({ index: 1, a: 29 });

    expect(() =>
      handlers.searchHit.run({ layoutId: layout.layoutId, searchId: old.searchId, target: { index: 0 } }, ctx),
    ).toThrow(StaleError);
  });

  it('lists the changes page by page', async () => {
    const handlers = createHandlers();
    await handlers.compare.run({ a: new Blob(['a\nb\nc\n']), b: new Blob(['a\nB\nc\nd\n']), ...settings }, ctx);
    const page = unwrapTransfer(await handlers.changes.run({ from: 1, count: 10, filter: 'all' }, ctx)).value;
    expect(page.from).toBe(1);
    expect(page.entries).toMatchObject([{ number: 2, kind: 'insert', bStart: 3, a: null }]);
    expect(unwrapTransfer(await handlers.changeCounts.run({}, ctx)).value).toEqual({
      replace: 1,
      delete: 0,
      insert: 1,
    });
    // filtered: the numbers stay those of the full list
    const added = unwrapTransfer(await handlers.changes.run({ from: 0, count: 10, filter: 'insert' }, ctx)).value;
    expect(added.entries.map((entry) => entry.number)).toEqual([2]);
  });
});

describe('structural comparison', () => {
  /** A handler's result without the transfer wrapper. */
  const value = async <T>(outcome: Promise<T | WithTransfer<T>> | T | WithTransfer<T>): Promise<T> =>
    unwrapTransfer<T>(await outcome).value;
  it('compares JSON files by structure and pages through the tree and the changes', async () => {
    const handlers = createHandlers();
    const ctx = immediateContext();
    const result = await value(
      handlers.compare.run(
        {
          ...settings,
          names: { a: 'a.json', b: 'b.json5' },
          a: new Blob(['{"name": "x", "items": [1, 2], "old": true}']),
          b: new Blob(["{items: [1, 3], name: 'x', new: null}"]),
        },
        ctx,
      ),
    );
    expect(result).toMatchObject({ kind: 'tree', summary: { stats: { added: 1, removed: 1, changed: 1, moved: 0 } } });
    expect(result.kind === 'tree' && result.summary.b.format).toBe('json5');

    const layout = await value(handlers.treeLayout.run({ collapsed: [] }, ctx));
    const { rows } = await value(handlers.treeRows.run({ layoutId: layout.layoutId, from: 0, count: 50 }, ctx));
    expect(rows.map((row) => `${'  '.repeat(row.depth)}${row.label || '…'} ${row.kind}`)).toEqual([
      '$ branch',
      '  items branch',
      '    [1] changed',
      '    … unchanged',
      '  new added',
      '  old removed',
      '  … unchanged',
    ]);
    const { entries } = await value(handlers.treeChanges.run({ from: 0, count: 10, filter: 'all', group: null }, ctx));
    expect(entries.map((entry) => `${entry.kind} ${entry.display} ${entry.a ?? ''} ${entry.b ?? ''}`)).toEqual([
      'changed $.items[1] 2 3',
      'added $.new  null',
      'removed $.old true ',
    ]);
    // patterns, and the changes of one group
    const { groups, total } = await value(handlers.treePatterns.run({ limit: 2 }, ctx));
    expect(total).toBe(3);
    expect(groups.map((group) => group.display)).toEqual(['$.items[*]', '$.new']);
    const inGroup = await value(handlers.treeChanges.run({ from: 0, count: 10, filter: 'all', group: 1 }, ctx));
    expect(inGroup.entries.map((entry) => entry.number)).toEqual([2]);
    // collapsing a node hides its children; a newer layout makes the old one stale
    const collapsed = await value(handlers.treeLayout.run({ collapsed: [rows[1]?.node ?? -1] }, ctx));
    expect(collapsed.totalRows).toBe(5);
    expect(() => handlers.treeRows.run({ layoutId: layout.layoutId, from: 0, count: 1 }, ctx)).toThrow(StaleError);
  });

  it('falls back to the text diff when a JSON file is broken, and says why', async () => {
    const result = await value(
      createHandlers().compare.run(
        { ...settings, names: { a: 'a.json', b: 'b.json' }, a: new Blob(['{"a": 1}']), b: new Blob(['{"a": }']) },
        immediateContext(),
      ),
    );
    expect(result).toMatchObject({
      kind: 'text',
      structureError: 'B is not valid JSON (line 1, column 7: expected a value, found "}")',
    });
  });

  it('compares JSON as text when structure is switched off', async () => {
    const result = await value(
      createHandlers().compare.run(
        {
          ...settings,
          structure: { ...settings.structure, enabled: false },
          names: { a: 'a.json', b: 'b.json' },
          a: new Blob(['{"a": 1}']),
          b: new Blob(['{"a": 2}']),
        },
        immediateContext(),
      ),
    );
    expect(result.kind).toBe('text');
  });

  it('compares the formulas of workbooks compared as text too, if asked to', async () => {
    const a = await writeWorkbook([
      {
        name: 'S',
        rows: [
          ['x', 'y'],
          [1, { formula: 'A2*2', value: 2 }],
        ],
      },
    ]);
    const b = await writeWorkbook([
      {
        name: 'S',
        rows: [
          ['x', 'y'],
          [1, { formula: 'A2+1', value: 2 }],
        ],
      },
    ]);
    const run = async (enabled: boolean, formulas: boolean) =>
      value(
        createHandlers().compare.run(
          {
            ...settings,
            structure: { ...settings.structure, enabled, table: { ...settings.structure.table, formulas } },
            names: { a: 'a.xlsx', b: 'b.xlsx' },
            a,
            b,
          },
          immediateContext(),
        ),
      );
    // the same value, other formulas
    expect(await run(false, false)).toMatchObject({ kind: 'text', summary: { stats: { changes: 0 } } });
    expect(await run(false, true)).toMatchObject({ kind: 'text', summary: { stats: { changes: 1 } } });
    expect(await run(true, true)).toMatchObject({ kind: 'table', summary: { changes: 1 } });
  });

  it('reads the files as the chosen format for the structure, also with Reformat off', async () => {
    const json = (price: number) => JSON.stringify({ items: [{ id: 1, price }] }, null, 2);
    for (const mode of ['off', 'auto'] as const) {
      const result = await value(
        createHandlers().compare.run(
          {
            ...settings,
            reformat: { ...settings.reformat, mode, format: 'json' },
            names: { a: 'a.txt', b: 'b.txt' },
            a: new Blob([json(1)]),
            b: new Blob([json(2)]),
          },
          immediateContext(),
        ),
      );
      expect(result).toMatchObject({ kind: 'tree', summary: { stats: { changed: 1 } } });
    }
  });

  type TreeLimits = Record<keyof typeof LIMITS.tree, number>;

  /** Runs `body` with `LIMITS.tree` changed (the real limits need files of hundreds of MB). */
  async function withTreeLimits(limits: Partial<TreeLimits>, body: () => Promise<void>) {
    const tree = LIMITS.tree as TreeLimits;
    const saved = { ...tree };
    Object.assign(tree, limits);
    try {
      await body();
    } finally {
      Object.assign(tree, saved);
    }
  }

  it('says with every result whether the files are the same byte for byte', async () => {
    const names = { a: 'a.json', b: 'b.json' };
    const run = async (a: string, b: string) =>
      value(createHandlers().compare.run({ ...settings, names, a: new Blob([a]), b: new Blob([b]) }, ctx));
    expect(await run('{"a": 1}', '{"a": 1}')).toMatchObject({ kind: 'tree', identicalBytes: true });
    // the same data: no changes, but other bytes
    expect(await run('{"a": 1}', '{"a":1}')).toMatchObject({ kind: 'tree', identicalBytes: false });
    expect(await run('{"a": 1}', '{"a": 2}')).toMatchObject({ kind: 'tree', identicalBytes: false });
    const text = await value(
      createHandlers().compare.run(
        { ...settings, a: new Blob(['x' + String.fromCharCode(10)]), b: new Blob(['x' + String.fromCharCode(13, 10)]) },
        ctx,
      ),
    );
    expect(text).toMatchObject({ kind: 'text', identicalBytes: false });
  });

  it('compares JSON above the tree byte limit as text, and says why', async () => {
    await withTreeLimits({ hardBytes: 1_000_000 }, async () => {
      // valid JSON, padded with whitespace past the limit
      const large = new Blob(['{"a": 1}', new Uint8Array(1_000_001).fill(0x20)]);
      const result = await value(
        createHandlers().compare.run(
          { ...settings, names: { a: 'a.json', b: 'b.json' }, a: large, b: new Blob(['{"a": 2}']) },
          immediateContext(),
        ),
      );
      expect(result).toMatchObject({
        kind: 'text',
        structureError: 'the files are larger than 1 MB, too large to compare by structure in the browser',
      });
    });
  });

  it('compares JSON over the value budget, or with too many changes, as text, and says why', async () => {
    const names = { a: 'a.json', b: 'b.json' };
    const run = async (a: string, b: string) =>
      value(
        createHandlers().compare.run({ ...settings, names, a: new Blob([a]), b: new Blob([b]) }, immediateContext()),
      );
    // 3 values per side, a change costs 5
    await withTreeLimits({ budget: 10, changeUnits: 5 }, async () => {
      expect(await run('[1, 2]', '[1, 2]')).toMatchObject({ kind: 'tree' });
      expect(await run('[1, 2]', '[1, 3]')).toMatchObject({
        kind: 'text',
        structureError: 'they differ in too many places to compare by structure in the browser',
      });
    });
    await withTreeLimits({ budget: 11, changeUnits: 5 }, async () => {
      expect(await run('[1, 2]', '[1, 3]')).toMatchObject({ kind: 'tree' });
    });
    await withTreeLimits({ budget: 5 }, async () => {
      expect(await run('[1, 2]', '[1, 2]')).toMatchObject({
        kind: 'text',
        structureError: 'together they hold more than 5 values, too many to compare by structure in the browser',
      });
    });
  });

  it('compares text above the index limit in index mode, with rows and search read from the files', async () => {
    const handlers = createHandlers();
    const line = `${'x'.repeat(99)}\n`;
    const count = Math.ceil(LIMITS.text.indexBytes / line.length) + 10;
    const a = new Blob([line.repeat(count)]);
    const b = new Blob([line.repeat(1000), 'changed\n', line.repeat(count - 1001)]);
    const result = await handlers.compare.run({ a, b, ...settings }, ctx);
    expect(result).toMatchObject({ kind: 'text', summary: { indexed: true, stats: { modified: 1 } } });
    const layout = unwrapTransfer(await handlers.layout.run({ mode: 'split', context: 1, expanded: [] }, ctx)).value;
    const { rows } = unwrapTransfer(
      await handlers.rows.run({ layoutId: layout.layoutId, from: 0, count: 5 }, ctx),
    ).value;
    expect(rows).toContainEqual(
      expect.objectContaining({ kind: 'replace', b: expect.objectContaining({ index: 1000, text: 'changed' }) }),
    );
    const search = unwrapTransfer(await handlers.search.run({ query: 'changed', caseSensitive: true }, ctx)).value;
    expect(search.total).toBe(1);
    // nothing to download: index mode never reformats
    await expect(async () => handlers.formatted.run({ side: 'a' }, ctx)).rejects.toThrow('index');
  });
});
