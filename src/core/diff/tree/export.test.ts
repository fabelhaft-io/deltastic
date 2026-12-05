import { describe, expect, it } from 'vitest';
import { parseJson } from '../../formats/json/parse.ts';
import type { JsonNode } from '../../model/tree.ts';
import { immediateContext } from '../../model/task.ts';
import { DEFAULT_TREE_DIFF_OPTIONS, type TreeDiffOptions } from '../../normalize/tree.ts';
import { diffTrees } from './diff.ts';
import { exportTree, serializeToString, type TreeExportFormat } from './export.ts';

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Op = { op: 'add' | 'remove' | 'replace'; path: string; value?: Json };

async function exportedBlob(a: string, b: string, format: TreeExportFormat, options: Partial<TreeDiffOptions> = {}) {
  const rootA = parseJson(a);
  const rootB = parseJson(b);
  const fullOptions = { ...DEFAULT_TREE_DIFF_OPTIONS, ...options };
  const diff = await diffTrees(rootA, rootB, fullOptions, immediateContext());
  return exportTree({ diff, rootA, rootB, options: fullOptions, names: { a: 'a.json', b: 'b.json' } }, format);
}

/** The export as text (`Blob.text()` drops a byte order mark). */
async function exported(a: string, b: string, format: TreeExportFormat, options: Partial<TreeDiffOptions> = {}) {
  return (await exportedBlob(a, b, format, options)).text();
}

/** A minimal RFC 6902 applier (add / remove / replace), strict about missing targets. */
function applyPatch(document: Json, ops: Op[]): Json {
  let root = structuredClone(document);
  for (const { op, path, value } of ops) {
    if (path === '') {
      root = op === 'remove' ? null : structuredClone(value as Json);
      continue;
    }
    const segments = path
      .split('/')
      .slice(1)
      .map((segment) => segment.replaceAll('~1', '/').replaceAll('~0', '~'));
    const last = segments.pop() as string;
    let parent: Json = root;
    for (const segment of segments) {
      const next: Json | undefined = Array.isArray(parent)
        ? parent[Number(segment)]
        : (parent as Record<string, Json>)[segment];
      if (next === undefined || next === null || typeof next !== 'object') {
        throw new Error(`${op} ${path}: no container at ${segment}`);
      }
      parent = next;
    }
    if (Array.isArray(parent)) {
      const index = last === '-' ? parent.length : Number(last);
      const limit = op === 'add' ? parent.length : parent.length - 1;
      if (!Number.isInteger(index) || index < 0 || index > limit) {
        throw new Error(`${op} ${path}: index out of range`);
      }
      if (op === 'add') {
        parent.splice(index, 0, structuredClone(value as Json));
      } else if (op === 'remove') {
        parent.splice(index, 1);
      } else {
        parent[index] = structuredClone(value as Json);
      }
    } else {
      const object = parent as Record<string, Json>;
      if (op !== 'add' && !(last in object)) {
        throw new Error(`${op} ${path}: no member`);
      }
      if (op === 'remove') {
        delete object[last];
      } else {
        object[last] = structuredClone(value as Json);
      }
    }
  }
  return root;
}

async function patched(a: string, b: string, options: Partial<TreeDiffOptions> = {}) {
  const patch = JSON.parse(await exported(a, b, 'patch', options)) as Op[];
  return { patch, result: applyPatch(JSON.parse(a) as Json, patch) };
}

/** A seeded random number generator (mulberry32), so failures can be reproduced. */
function random(seed: number) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomValue(next: () => number, depth: number): Json {
  const roll = next();
  if (depth <= 0 || roll < 0.4) {
    return roll < 0.1 ? null : roll < 0.25 ? Math.floor(next() * 100) : `s${Math.floor(next() * 10)}`;
  }
  if (roll < 0.7) {
    return Array.from({ length: Math.floor(next() * 6) }, () => randomValue(next, depth - 1));
  }
  const object: Record<string, Json> = {};
  for (let i = Math.floor(next() * 5); i > 0; i--) {
    object[`k${Math.floor(next() * 8)}`] = randomValue(next, depth - 1);
  }
  return object;
}

/** A copy with random edits: values replaced, elements inserted / removed, members added / removed. */
function mutate(value: Json, next: () => number): Json {
  if (next() < 0.1) {
    return randomValue(next, 2);
  }
  if (Array.isArray(value)) {
    const copy = value.map((item) => (next() < 0.3 ? mutate(item, next) : item));
    if (next() < 0.4 && copy.length > 0) {
      copy.splice(Math.floor(next() * copy.length), 1);
    }
    if (next() < 0.4) {
      copy.splice(Math.floor(next() * (copy.length + 1)), 0, randomValue(next, 2));
    }
    return copy;
  }
  if (value !== null && typeof value === 'object') {
    const copy: Record<string, Json> = {};
    for (const [key, member] of Object.entries(value)) {
      if (next() < 0.15) {
        continue;
      }
      copy[key] = next() < 0.3 ? mutate(member, next) : member;
    }
    if (next() < 0.3) {
      copy[`n${Math.floor(next() * 4)}`] = randomValue(next, 2);
    }
    return copy;
  }
  return value;
}

/** Arrays sorted by their elements' text (keys sorted first), recursively: equal up to order. */
function unordered(value: Json): Json {
  if (Array.isArray(value)) {
    return value
      .map(unordered)
      .map((item) => [JSON.stringify(item), item] as const)
      .sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0))
      .map(([, item]) => item);
  }
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0))
        .map(([key, member]) => [key, unordered(member)]),
    );
  }
  return value;
}

describe('JSON Patch export', () => {
  it('turns A into B: changes, removals and additions', async () => {
    const a = '{"name": "x", "items": [1, 2, 3, 4], "nested": {"a": [{"b": 1}, {"b": 2}]}, "gone": true}';
    const b = '{"name": "y", "items": [0, 2, 4, 5], "nested": {"a": [{"b": 2}, {"b": 3}, {"c": 1}]}, "new": [1]}';
    const { patch, result } = await patched(a, b);
    expect(result).toEqual(JSON.parse(b));
    expect(patch.map((op) => op.op)).toEqual(expect.arrayContaining(['replace', 'remove', 'add']));
  });

  it('replaces an array with moved elements as a whole', async () => {
    const a = '{"rows": [{"id": 1, "v": 1}, {"id": 2, "v": 2}, {"id": 3, "v": 3}]}';
    const b = '{"rows": [{"id": 3, "v": 3}, {"id": 1, "v": 9}, {"id": 4, "v": 4}]}';
    const { patch, result } = await patched(a, b, { arrays: [{ path: '/rows', mode: 'key', key: 'id' }] });
    expect(result).toEqual(JSON.parse(b));
    expect(patch).toEqual([{ op: 'replace', path: '/rows', value: JSON.parse(b).rows }]);
  });

  it('matches by key without moves element by element', async () => {
    const a = '[{"id": 1, "v": 1}, {"id": 2, "v": 2}, {"id": 3, "v": 3}]';
    const b = '[{"id": 1, "v": 1}, {"id": 3, "v": 4}, {"id": 5, "v": 5}]';
    const { patch, result } = await patched(a, b, { arrays: [{ path: '', mode: 'key', key: 'id' }] });
    expect(result).toEqual(JSON.parse(b));
    expect(patch).toEqual([
      { op: 'replace', path: '/2/v', value: 4 },
      { op: 'remove', path: '/1' },
      { op: 'add', path: '/2', value: { id: 5, v: 5 } },
    ]);
  });

  it('keeps A spelling of keys compared case-insensitively', async () => {
    const { result } = await patched('{"Customer": {"a": 1}}', '{"customer": {"a": 1, "b": 2}}', {
      ignoreKeyCase: true,
    });
    expect(result).toEqual({ Customer: { a: 1, b: 2 } });
  });

  it('gives a set the same elements', async () => {
    const a = '{"tags": ["a", "b", "c", "b"]}';
    const b = '{"tags": ["c", "d", "b", "a"]}';
    const { result } = await patched(a, b, { arrays: [{ path: '/tags', mode: 'set' }] });
    expect((result as { tags: string[] }).tags.toSorted()).toEqual(['a', 'b', 'c', 'd']);
  });

  it('escapes keys and keeps exact numbers', async () => {
    const patch = await exported('{"a/b": 1, "t~": 2}', '{"a/b": 1.50, "t~": 12345678901234567890}', 'patch');
    expect(patch).toBe(
      '[\n{"op":"replace","path":"/a~1b","value":1.5},\n{"op":"replace","path":"/t~0","value":12345678901234567890}\n]\n',
    );
    expect(await exported('{"a": 1}', '{"a": 1}', 'patch')).toBe('[]\n');
  });

  it('turns random documents into each other', async () => {
    for (let seed = 1; seed <= 300; seed++) {
      const next = random(seed);
      const a = randomValue(next, 4);
      const b = mutate(a, next);
      const { result } = await patched(JSON.stringify(a), JSON.stringify(b));
      expect(result, `seed ${seed}`).toEqual(b);
    }
  });

  it('turns random documents into each other up to element order, when order is ignored', async () => {
    for (let seed = 1; seed <= 300; seed++) {
      const next = random(seed);
      const a = randomValue(next, 4);
      const b = mutate(a, next);
      const { result } = await patched(JSON.stringify(a), JSON.stringify(b), { ignoreOrder: true });
      expect(unordered(result), `seed ${seed}`).toEqual(unordered(b));
    }
  });

  it('replaces an element of an unordered array that has additions inside, at its A path', async () => {
    const a = '[{"id":1,"a":1,"r":0},{"id":2}]';
    const b = '[{"id":2},{"id":1,"a":1,"b":2}]';
    const { patch, result } = await patched(a, b, { ignoreOrder: true });
    expect(patch).toEqual([{ op: 'replace', path: '/0', value: { id: 1, a: 1, b: 2 } }]);
    expect(unordered(result)).toEqual(unordered(JSON.parse(b) as Json));
    // equal indices are no proof: y is matched as it is, so p is at index 0 once x is removed
    const c = '[{"id":"x"},{"id":"p","v":1},{"id":"y"}]';
    const d = '[{"id":"y"},{"id":"p","v":1,"w":2},{"id":"q"}]';
    expect(unordered((await patched(c, d, { ignoreOrder: true })).result)).toEqual(unordered(JSON.parse(d) as Json));
  });

  it('turns random arrays of elements with an id into each other, unordered', async () => {
    const variants: Array<{ label: string; options: Partial<TreeDiffOptions> }> = [
      { label: 'ignoreOrder', options: { ignoreOrder: true } },
      { label: 'set', options: { arrays: [{ path: '', mode: 'set' }], ignoreOrder: true } },
      { label: 'key + ignoreOrder', options: { arrays: [{ path: '', mode: 'key', key: 'id' }], ignoreOrder: true } },
      { label: 'set, nested by position', options: { arrays: [{ path: '', mode: 'set' }] } },
    ];
    for (const { label, options } of variants) {
      for (let seed = 1; seed <= 200; seed++) {
        const next = random(seed);
        const make = (id: number): Json => {
          const element: Record<string, Json> = { id };
          for (let i = Math.floor(next() * 3); i > 0; i--) {
            element[`k${Math.floor(next() * 4)}`] = randomValue(next, 2);
          }
          return element;
        };
        const a = Array.from({ length: Math.floor(next() * 8) }, (_, i) => make(i));
        const b = a
          .filter(() => next() > 0.2)
          .map((element) =>
            next() < 0.5 ? { ...(mutate(element, next) as object), id: (element as { id: Json }).id } : element,
          )
          .concat(Array.from({ length: Math.floor(next() * 3) }, (_, i) => make(100 + i)))
          .sort(() => (next() < 0.3 ? -1 : 0));
        const { result } = await patched(JSON.stringify(a), JSON.stringify(b), options);
        // the root array is unordered in every variant; nested ones only with ignoreOrder
        const byId = (list: Json) =>
          (list as Json[]).toSorted((x, y) => Number((x as { id: number }).id) - Number((y as { id: number }).id));
        const comparable = options.ignoreOrder ? unordered : byId;
        expect(comparable(result), `${label}, seed ${seed}`).toEqual(comparable(b));
      }
    }
  });

  it('turns random keyed arrays into each other, with moves', async () => {
    for (let seed = 1; seed <= 200; seed++) {
      const next = random(seed);
      const make = (id: number) => ({ id, v: Math.floor(next() * 3), tags: [Math.floor(next() * 3)] });
      const a = Array.from({ length: Math.floor(next() * 8) }, (_, i) => make(i));
      const b = a
        .filter(() => next() > 0.2)
        .map((row) => (next() < 0.3 ? { ...row, v: row.v + 1 } : row))
        .concat(Array.from({ length: Math.floor(next() * 3) }, (_, i) => make(100 + i)))
        .sort(() => (next() < 0.15 ? -1 : 0));
      const { result } = await patched(JSON.stringify({ list: a }), JSON.stringify({ list: b }), {
        arrays: [{ path: '/list', mode: 'key', key: 'id' }],
      });
      expect(result, `seed ${seed}`).toEqual({ list: b });
    }
  });
});

describe('JSON and CSV export', () => {
  it('writes every change with its full values', async () => {
    const text = await exported('{"a": 1, "b": [1, 2], "c": "x"}', '{"a": 2, "b": [1, 2, {"d": null}]}', 'json');
    const parsed = JSON.parse(text) as { a: string; stats: object; changes: object[] };
    expect(parsed.a).toBe('a.json');
    expect(parsed.stats).toEqual({ added: 1, removed: 1, changed: 1, moved: 0 });
    expect(parsed.changes).toEqual([
      { kind: 'changed', path: '/a', a: 1, b: 2 },
      { kind: 'added', path: '/b/2', b: { d: null } },
      { kind: 'removed', path: '/c', a: 'x' },
    ]);
  });

  it('writes moves with where the element was', async () => {
    const text = await exported('[{"id": 1}, {"id": 2}]', '[{"id": 2}, {"id": 1}]', 'json', {
      arrays: [{ path: '', mode: 'key', key: 'id' }],
    });
    expect((JSON.parse(text) as { changes: object[] }).changes).toEqual([{ kind: 'moved', path: '/0', from: '/1' }]);
  });

  it('writes CSV with readable paths, quoted where needed', async () => {
    const blob = await exportedBlob('{"a b": "x,y", "n": 1}', '{"a b": "say \\"hi\\"", "n": 1, "m": [1, 2]}', 'csv');
    // a byte order mark, so spreadsheet programs read UTF-8
    expect(Array.from(new Uint8Array(await blob.slice(0, 3).arrayBuffer()))).toEqual([0xef, 0xbb, 0xbf]);
    expect((await blob.text()).split('\r\n')).toEqual([
      'number,kind,path,json_pointer,a,b,moved_from',
      '1,changed,"$[""a b""]",/a b,"""x,y""","""say \\""hi\\""""",',
      '2,added,$.m,/m,,"[1,2]",',
      '',
    ]);
  });

  it('serializes deep trees and JSON5 values as JSON', () => {
    const depth = 20_000;
    const deep = parseJson(`${'['.repeat(depth)}1${']'.repeat(depth)}`) as JsonNode;
    expect(serializeToString(deep)).toHaveLength(depth * 2 + 1);
    expect(serializeToString(parseJson('{a: Infinity, b: NaN, c: -Infinity, d: 0x10}') as JsonNode)).toBe(
      '{"a":"Infinity","b":"NaN","c":"-Infinity","d":16}',
    );
  });
});

describe('changed elements export', () => {
  const both = async (a: string, b: string, options: Partial<TreeDiffOptions> = {}) => ({
    a: JSON.parse(await exported(a, b, 'changed-a', options)) as Json,
    b: JSON.parse(await exported(a, b, 'changed-b', options)) as Json,
  });
  const byId: Partial<TreeDiffOptions> = { arrays: [{ path: '/items', mode: 'key', key: 'id' }] };
  const doc = (items: object[], meta: object = { source: 'x' }) => JSON.stringify({ meta, items });

  it('keeps every element with a change inside, complete, each side as it is - and nothing else', async () => {
    const a = doc([
      { id: 1, name: 'same', tags: ['a'] },
      { id: 2, name: 'old', tags: ['a'] },
      { id: 3, name: 'gone', tags: [] },
    ]);
    const b = doc([
      { id: 1, name: 'same', tags: ['a'] },
      { id: 2, name: 'new', tags: ['a'] },
      { id: 4, name: 'added', tags: [] },
    ]);
    expect(await both(a, b, byId)).toEqual({
      a: {
        items: [
          { id: 2, name: 'old', tags: ['a'] },
          { id: 3, name: 'gone', tags: [] },
        ],
      },
      b: {
        items: [
          { id: 2, name: 'new', tags: ['a'] },
          { id: 4, name: 'added', tags: [] },
        ],
      },
    });
  });

  it('takes the outermost element for a change deep inside, also an addition or a removal there', async () => {
    const a = doc([
      { id: 1, parts: [{ n: 1 }, { n: 2 }] },
      { id: 2, parts: [] },
      { id: 3, x: 1 },
    ]);
    const b = doc([{ id: 1, parts: [{ n: 1 }, { n: 20 }] }, { id: 2, parts: [{ n: 9 }] }, { id: 3 }]);
    const result = await both(a, b, byId);
    expect(result.a).toEqual({
      items: [
        { id: 1, parts: [{ n: 1 }, { n: 2 }] },
        { id: 2, parts: [] },
        { id: 3, x: 1 },
      ],
    });
    expect(result.b).toEqual({
      items: [{ id: 1, parts: [{ n: 1 }, { n: 20 }] }, { id: 2, parts: [{ n: 9 }] }, { id: 3 }],
    });
  });

  it('keeps changed values outside arrays as they are, with the way to them', async () => {
    const a = JSON.stringify({ meta: { version: 1, owner: 'x' }, items: [{ id: 1 }] });
    const b = JSON.stringify({ meta: { version: 2, owner: 'x' }, items: [{ id: 1 }], extra: true });
    expect(await both(a, b, byId)).toEqual({ a: { meta: { version: 1 } }, b: { meta: { version: 2 }, extra: true } });
  });

  it('gives the empty container without changes, and works on a top-level array', async () => {
    expect(await both('[1, 2]', '[1, 2]')).toEqual({ a: [], b: [] });
    expect(await both('[{"id": 1}, {"id": 2}]', '[{"id": 1}]')).toEqual({ a: [{ id: 2 }], b: [] });
  });

  it('keeps a moved element on both sides', async () => {
    // a key rule reports the elements that left their order as moved: here id 2, from /1 to /0
    const result = await both('[{"id": 1}, {"id": 2}]', '[{"id": 2}, {"id": 1}]', {
      arrays: [{ path: '', mode: 'key', key: 'id' }],
    });
    expect(result).toEqual({ a: [{ id: 2 }], b: [{ id: 2 }] });
  });

  it('writes pretty JSON, numbers as compared (canonical, like the other exports)', async () => {
    const text = await exported('{"a": [{"p": 1.50}], "k": 1}', '{"a": [{"p": 1.75}], "k": 1}', 'changed-b');
    expect(text).toBe('{\n  "a": [\n    {\n      "p": 1.75\n    }\n  ]\n}\n');
    expect(await exported('{"a": [{"p": 1.50}]}', '{"a": [{"p": 1.75}]}', 'changed-a')).toContain('"p": 1.5\n');
  });
});
