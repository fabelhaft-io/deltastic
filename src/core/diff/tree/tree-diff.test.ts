import { describe, expect, it } from 'vitest';
import { parseJson } from '../../formats/json/parse.ts';
import { displayPath, nodeAt, preview, toPointer, childPath } from '../../model/tree.ts';
import { immediateContext } from '../../model/task.ts';
import { DEFAULT_TREE_DIFF_OPTIONS, type TreeDiffOptions } from '../../normalize/tree.ts';
import { diffTrees, longestIncreasing, type TreeChange } from './diff.ts';

async function diff(a: string, b: string, options: Partial<TreeDiffOptions> = {}) {
  return diffTrees(parseJson(a), parseJson(b), { ...DEFAULT_TREE_DIFF_OPTIONS, ...options }, immediateContext());
}

/** Changes as short strings: `~ /a: 1 -> 2`, `+ /b: 3`, `- /c: 4`, `↕ /d/0 <- /d/1`. */
function summary(changes: TreeChange[]): string[] {
  return changes.map((change) => {
    const a = change.a ? preview(change.a) : '';
    const b = change.b ? preview(change.b) : '';
    switch (change.kind) {
      case 'added':
        return `+ ${change.path}: ${b}`;
      case 'removed':
        return `- ${change.path}: ${a}`;
      case 'changed':
        return `~ ${change.path}: ${a} -> ${b}`;
      case 'moved':
        return `↕ ${change.path} <- ${change.pathA ?? ''}`;
    }
  });
}

describe('tree diff: objects and scalars', () => {
  it('ignores key order, formatting and JSON vs. JSON5 notation', async () => {
    const json = '{"name": "Anna", "n": 1.0, "big": 12345678901234567890, "hex": 16, "list": [1, 2]}';
    const json5 = "// same data\n{list: [1, 2,], hex: 0x10, big: 12345678901234567890, n: 1, name: 'Anna',}";
    const result = await diff(json, json5);
    expect(result.changes).toEqual([]);
  });

  it('keeps big numbers exact', async () => {
    const result = await diff('{"id": 12345678901234567890}', '{"id": 12345678901234567891}');
    expect(summary(result.changes)).toEqual(['~ /id: 12345678901234567890 -> 12345678901234567891']);
  });

  it('reports added, removed and changed members in document order', async () => {
    const result = await diff(
      '{"a": 1, "b": {"x": true, "y": "old"}, "c": null}',
      '{"a": 1, "b": {"x": true, "y": "new", "z": []}, "d": "4"}',
    );
    expect(summary(result.changes)).toEqual(['~ /b/y: "old" -> "new"', '+ /b/z: []', '+ /d: "4"', '- /c: null']);
    expect(result.stats).toEqual({ added: 2, removed: 1, changed: 1, moved: 0 });
  });

  it('reports a type change as changed', async () => {
    const result = await diff('{"a": [1], "b": "1"}', '{"a": {"0": 1}, "b": 1}');
    expect(summary(result.changes)).toEqual(['~ /a: [1] -> {"0": 1}', '~ /b: "1" -> 1']);
  });

  it('escapes pointers and renders readable paths', async () => {
    const result = await diff('{"a/b": {"c~d": [1, 2]}}', '{"a/b": {"c~d": [1, 3]}}');
    expect(result.changes[0]?.path).toBe('/a~1b/c~0d/1');
    const root = parseJson('{"a/b": {"c~d": [1, 3]}, "items": [{"price": 1}]}');
    expect(displayPath('/a~1b/c~0d/1', root)).toBe('$["a/b"]["c~d"][1]');
    expect(displayPath('/items/0/price', root)).toBe('$.items[0].price');
    expect(nodeAt(root as never, '/items/0/price')).toMatchObject({ value: '1' });
    expect(toPointer(childPath(childPath(null, 'x'), '0'))).toBe('/x/0');
  });

  it('compares whole documents of different kinds and empty ones', async () => {
    expect(summary((await diff('1', '"1"')).changes)).toEqual(['~ : 1 -> "1"']);
    expect(summary((await diff('', '[]')).changes)).toEqual(['+ : []']);
  });
});

describe('tree diff: arrays', () => {
  it('aligns by position like lines: an inserted element is one addition', async () => {
    const a = JSON.stringify([{ id: 1 }, { id: 2 }, { id: 3 }]);
    const b = JSON.stringify([{ id: 1 }, { id: 9 }, { id: 2 }, { id: 3, x: 1 }]);
    expect(summary((await diff(a, b)).changes)).toEqual(['+ /1: {"id": 9}', '+ /3/x: 1']);
  });

  it('pairs replaced elements and compares them in depth', async () => {
    const result = await diff('[{"p": 1}, "x"]', '[{"p": 2}, "y", "z"]');
    expect(summary(result.changes)).toEqual(['~ /0/p: 1 -> 2', '~ /1: "x" -> "y"', '+ /2: "z"']);
  });

  it('compares as a set when asked', async () => {
    const arrays = [{ path: '/tags', mode: 'set' as const }];
    expect((await diff('{"tags": ["a", "b", "a"]}', '{"tags": ["b", "a", "a"]}', { arrays })).changes).toEqual([]);
    const result = await diff('{"tags": ["a", "b"]}', '{"tags": ["b", "c"]}', { arrays });
    expect(summary(result.changes)).toEqual(['+ /tags/1: "c"', '- /tags/0: "a"']);
  });

  it('matches elements by a key field and reports moves', async () => {
    const arrays = [{ path: '/items', mode: 'key' as const, key: 'id' }];
    const a = JSON.stringify({
      items: [
        { id: 1, v: 'a' },
        { id: 2, v: 'b' },
        { id: 3, v: 'c' },
        { id: 4, v: 'd' },
      ],
    });
    const b = JSON.stringify({
      items: [
        { id: 3, v: 'c' },
        { id: 1, v: 'a' },
        { id: 2, v: 'B' },
        { id: 5, v: 'e' },
      ],
    });
    expect(summary((await diff(a, b, { arrays })).changes)).toEqual([
      '↕ /items/0 <- /items/2',
      '~ /items/2/v: "b" -> "B"',
      '+ /items/3: {"id": 5, "v": "e"}',
      '- /items/3: {"id": 4, "v": "d"}',
    ]);
  });

  it('reports elements matched by key in B order, additions included', async () => {
    const a = '[{"id": 1, "v": 1}, {"id": 2, "v": 1}, {"id": 3}]';
    const b = '[{"id": 9}, {"id": 1, "v": 2}, {"id": 8}, {"id": 2, "v": 1}]';
    expect(summary((await diff(a, b, { arrays: [{ path: '', mode: 'key', key: 'id' }] })).changes)).toEqual([
      '+ /0: {"id": 9}',
      '~ /1/v: 1 -> 2',
      '+ /2: {"id": 8}',
      '- /2: {"id": 3}',
    ]);
  });

  it('matches by the key as written: ignored paths and empty = missing hide only its comparison', async () => {
    const arrays = [{ path: '/items', mode: 'key' as const, key: 'id' }];
    const a = '{"id": 5, "items": [{"id": 1, "v": 1}, {"id": 2, "v": 2}]}';
    const b = '{"id": 6, "items": [{"id": 2, "v": 2}, {"id": 1, "v": 1}]}';
    // "/id" is the top-level id, not the one in every element
    expect(summary((await diff(a, b, { arrays, ignorePaths: ['/id'] })).changes)).toEqual(['↕ /items/0 <- /items/1']);
    // a key that is ignored itself still identifies its element
    const c = '{"items": [{"id": 1, "v": 1}, {"id": 2, "v": 2}]}';
    const d = '{"items": [{"id": 2, "v": 2}, {"id": 1, "v": 3}]}';
    expect(summary((await diff(c, d, { arrays, ignorePaths: ['/items/*/id'] })).changes)).toEqual([
      '↕ /items/0 <- /items/1',
      '~ /items/1/v: 1 -> 3',
    ]);
    // an empty key value is a value
    const e = '{"items": [{"id": "", "v": 1}, {"id": "a", "v": 2}]}';
    const f = '{"items": [{"id": "", "v": 3}, {"id": "a", "v": 2}]}';
    expect(summary((await diff(e, f, { arrays, emptyIsMissing: true })).changes)).toEqual(['~ /items/0/v: 1 -> 3']);
  });

  it('applies rules with wildcards to nested arrays', async () => {
    const arrays = [{ path: '/orders/*/lines', mode: 'key' as const, key: 'sku' }];
    const a = '{"orders": [{"lines": [{"sku": "A", "q": 1}, {"sku": "B", "q": 2}]}]}';
    const b = '{"orders": [{"lines": [{"sku": "B", "q": 2}, {"sku": "A", "q": 5}]}]}';
    expect(summary((await diff(a, b, { arrays })).changes)).toEqual([
      // two swapped elements: one of them counts as moved
      '↕ /orders/0/lines/0 <- /orders/0/lines/1',
      '~ /orders/0/lines/1/q: 1 -> 5',
    ]);
  });

  it('marks a longest increasing run', () => {
    expect(Array.from(longestIncreasing([2, 0, 1, 3]))).toEqual([0, 1, 1, 1]);
    expect(Array.from(longestIncreasing([]))).toEqual([]);
  });
});

describe('tree diff: normalization', () => {
  it('ignores the order of array elements if asked', async () => {
    const a = '{"tags": ["a", "b", "c"], "rows": [{"id": 1, "v": 1}, {"id": 2, "v": 2}]}';
    const b = '{"tags": ["c", "a", "b"], "rows": [{"id": 2, "v": 2}, {"id": 1, "v": 1}]}';
    expect((await diff(a, b, { ignoreOrder: true })).changes).toEqual([]);
    // keyed arrays: no moves
    const keyed = await diff(a, b, { ignoreOrder: true, arrays: [{ path: '/rows', mode: 'key', key: 'id' }] });
    expect(keyed.changes).toEqual([]);
    // an explicit "by position" rule still counts the order
    const positional = await diff(a, b, { ignoreOrder: true, arrays: [{ path: '/tags', mode: 'position' }] });
    expect(positional.changes.length).toBeGreaterThan(0);
  });

  it('pairs what a set comparison leaves over by an identifying member', async () => {
    const a = '[{"id": 1, "v": 1}, {"id": 2, "v": 2}, {"id": 3, "v": 3}, {"kind": "x"}]';
    const b = '[{"id": 3, "v": 3}, {"id": 2, "v": 20}, {"id": 4, "v": 4}, {"kind": "y"}]';
    expect(summary((await diff(a, b, { arrays: [{ path: '', mode: 'set' }] })).changes)).toEqual([
      '~ /1/v: 2 -> 20',
      '+ /2: {"id": 4, "v": 4}',
      '+ /3: {"kind": "y"}',
      '- /0: {"id": 1, "v": 1}',
      '- /3: {"kind": "x"}',
    ]);
  });

  it('ignores paths, with wildcards', async () => {
    const a = '{"items": [{"id": 1, "updated": "mon"}], "meta": {"at": 1}}';
    const b = '{"items": [{"id": 1, "updated": "tue"}], "meta": {"at": 2}}';
    expect((await diff(a, b, { ignorePaths: ['/items/*/updated', '/meta'] })).changes).toEqual([]);
    expect((await diff(a, b, { ignorePaths: ['/meta'] })).changes).toHaveLength(1);
  });

  it('aligns arrays on the normalized elements', async () => {
    // without ignoring "updated", every element would differ and be paired by position
    const a = JSON.stringify([
      { id: 1, updated: 1 },
      { id: 2, updated: 1 },
    ]);
    const b = JSON.stringify([
      { id: 0, updated: 2 },
      { id: 1, updated: 2 },
      { id: 2, updated: 2 },
    ]);
    expect(summary((await diff(a, b, { ignorePaths: ['/*/updated'] })).changes)).toEqual([
      '+ /0: {"id": 0, "updated": 2}',
    ]);
  });

  it('compares keys case-insensitively and treats empty as missing', async () => {
    expect((await diff('{"Name": "x"}', '{"name": "x"}', { ignoreKeyCase: true })).changes).toEqual([]);
    const emptyA = '{"a": 1, "b": null, "c": "", "d": [], "e": {}}';
    expect((await diff(emptyA, '{"a": 1}', { emptyIsMissing: true })).changes).toEqual([]);
    expect(summary((await diff('{"a": null}', '{"a": 2}', { emptyIsMissing: true })).changes)).toEqual(['+ /a: 2']);
  });

  it('takes the last of duplicate keys, also if it is empty', async () => {
    expect((await diff('{"a": 1, "a": null}', '{}', { emptyIsMissing: true })).changes).toEqual([]);
    expect(summary((await diff('{"a": null, "a": 1}', '{}', { emptyIsMissing: true })).changes)).toEqual(['- /a: 1']);
  });
});

describe('tree diff: scale', () => {
  it('matches 100,000 elements by key quickly', async () => {
    const n = 100_000;
    const items = Array.from({ length: n }, (_, i) => ({ id: i, price: i * 1.5 }));
    const shuffled = [...items].reverse().map((entry) => (entry.id === 500 ? { ...entry, price: -1 } : entry));
    const start = performance.now();
    const result = await diff(JSON.stringify({ items }), JSON.stringify({ items: shuffled }), {
      arrays: [{ path: '/items', mode: 'key', key: 'id' }],
    });
    const seconds = (performance.now() - start) / 1000;
    expect(result.stats.changed).toBe(1);
    // reversed: all but one element moved
    expect(result.stats.moved).toBe(n - 1);
    expect(seconds).toBeLessThan(10);
  });

  it('handles deep nesting without recursion', async () => {
    const depth = 20_000;
    const a = `${'['.repeat(depth)}1${']'.repeat(depth)}`;
    const result = await diff(a, a.replace('1', '2'));
    expect(result.changes).toHaveLength(1);
    expect(result.changes[0]?.path).toBe('/0'.repeat(depth));
  });
});
