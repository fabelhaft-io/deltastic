import { describe, expect, it } from 'vitest';
import { DEFAULT_TEXT_DIFF_OPTIONS } from '../core/diff/text/compare.ts';
import { DEFAULT_REFORMAT_SETTINGS } from '../core/reformat/prepare.ts';
import { immediateContext } from '../core/model/task.ts';
import { createHandlers } from './handlers.ts';
import { StaleError, unwrapTransfer } from './protocol.ts';

const ctx = immediateContext();
const settings = {
  names: { a: 'a.txt', b: 'b.txt' },
  options: DEFAULT_TEXT_DIFF_OPTIONS,
  reformat: DEFAULT_REFORMAT_SETTINGS,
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
