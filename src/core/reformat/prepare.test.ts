import { describe, expect, it } from 'vitest';
import { compareTextFiles, DEFAULT_TEXT_DIFF_OPTIONS } from '../diff/text/compare.ts';
import { detectFormat, looksMinified } from '../formats/detect.ts';
import { immediateContext } from '../model/task.ts';
import {
  DEFAULT_REFORMAT_SETTINGS,
  linesToBlob,
  planReformat,
  readForComparison,
  type ReformatSettings,
} from './prepare.ts';

const names = { a: 'a.json', b: 'b.json' };

async function prepare(a: string, b: string, settings: Partial<ReformatSettings> = {}, files = names) {
  return readForComparison(
    new Blob([a]),
    new Blob([b]),
    files,
    { ...DEFAULT_REFORMAT_SETTINGS, ...settings },
    immediateContext(),
  );
}

/** Reads both sides as Reformat would and diffs them: the stats and what was done. */
async function compare(a: string, b: string, settings: Partial<ReformatSettings> = {}, files = names) {
  const prepared = await prepare(a, b, settings, files);
  if (prepared.kind !== 'text') {
    throw new Error('not text');
  }
  const comparison = await compareTextFiles(prepared.a, prepared.b, DEFAULT_TEXT_DIFF_OPTIONS, immediateContext());
  return { stats: comparison.summary.stats, reformat: prepared.reformat, a: prepared.a, b: prepared.b };
}

/** A JSON document with many values, minified and pretty-printed by hand (4 spaces, other key spacing). */
const records = Array.from({ length: 40 }, (_, i) => ({ id: i, name: `item ${i}`, tags: ['x', 'y'], ok: i % 2 === 0 }));
const MINIFIED_JSON = JSON.stringify({ records, total: 40 });
const PRETTY_JSON = JSON.stringify({ records, total: 40 }, null, 4);

const xmlItems = records.map((r) => `<item id="${r.id}"><name>${r.name}</name><ok>${r.ok}</ok></item>`);
const MINIFIED_XML = `<?xml version="1.0"?><items>${xmlItems.join('')}</items>`;
const PRETTY_XML = `<?xml version="1.0"?>\n<items>\n${records
  .map((r) => `    <item id="${r.id}">\n        <name>${r.name}</name>\n        <ok>${r.ok}</ok>\n    </item>`)
  .join('\n')}\n</items>\n`;

describe('Reformat before the diff', () => {
  it('finds no differences between minified and pretty JSON with the same content', async () => {
    const { stats, reformat } = await compare(MINIFIED_JSON, PRETTY_JSON);
    expect(reformat).toMatchObject({ format: 'json', applied: 'pretty', reason: 'minified', error: null });
    expect(reformat.minified).toEqual({ a: true, b: false });
    expect(stats.changes).toBe(0);
  });

  it('shows one changed value in minified JSON as exactly one changed line', async () => {
    const { stats } = await compare(MINIFIED_JSON, MINIFIED_JSON.replace('"item 17"', '"item seventeen"'));
    expect(stats).toEqual({ added: 0, removed: 0, modified: 1, changes: 1 });
  });

  it('does the same for XML', async () => {
    const files = { a: 'a.xml', b: 'b.xml' };
    expect((await compare(MINIFIED_XML, PRETTY_XML, {}, files)).stats.changes).toBe(0);
    const { stats } = await compare(MINIFIED_XML, MINIFIED_XML.replace('<ok>true</ok>', '<ok>maybe</ok>'), {}, files);
    expect(stats).toEqual({ added: 0, removed: 0, modified: 1, changes: 1 });
  });

  it('compares canonically: key order and number notation do not count', async () => {
    const { stats, reformat } = await compare('{"b": 1.0, "a": [1, 2]}', '{a: [1, 2], b: 1, /* c */}', {
      mode: 'canonical',
    });
    expect(reformat.applied).toBe('canonical');
    expect(reformat.notes).toEqual(['B: 1 comment dropped']);
    expect(stats.changes).toBe(0);
  });

  it('leaves readable files as they are in auto mode', async () => {
    const { reformat, a } = await compare(PRETTY_JSON, PRETTY_JSON);
    expect(reformat).toMatchObject({ format: 'json', applied: 'off', reason: 'not-minified' });
    expect(a.lines[1]).toBe('    "records": [');
  });

  it('falls back to plain text for both sides if one has a syntax error', async () => {
    const { reformat, a, b } = await compare(MINIFIED_JSON, '{"a": 1,, "b": 2}', { mode: 'pretty' });
    expect(reformat).toMatchObject({ applied: 'off', reason: 'error' });
    expect(reformat.error).toEqual({
      side: 'B',
      message: 'B is not valid JSON (line 1, column 9: expected a key, found ",")',
    });
    expect(a.lines).toEqual([MINIFIED_JSON]);
    expect(b.lines).toEqual(['{"a": 1,, "b": 2}']);
  });

  it('formats an empty side like the other one', async () => {
    const { reformat, b } = await compare('', MINIFIED_JSON, {}, { a: 'pasted text (A)', b: 'pasted text (B)' });
    expect(reformat).toMatchObject({ format: 'json', applied: 'pretty' });
    expect(b.lines[0]).toBe('{');
  });

  it('reports binary input', async () => {
    expect((await prepare('a\0b', '{}')).kind).toBe('binary');
  });

  it('turns the lines into a file again', async () => {
    expect(await linesToBlob(['{', '  "a": 1', '}']).text()).toBe('{\n  "a": 1\n}\n');
  });
});

describe('planReformat', () => {
  const both = { a: 'json', b: 'json' } as const;
  const notMinified = { a: false, b: false };

  it('follows the chosen mode and format', () => {
    expect(planReformat({ ...DEFAULT_REFORMAT_SETTINGS, mode: 'off' }, both, { a: true, b: true }, 0)).toMatchObject({
      applied: 'off',
      reason: 'off',
    });
    expect(planReformat({ ...DEFAULT_REFORMAT_SETTINGS, mode: 'pretty' }, both, notMinified, 0)).toMatchObject({
      applied: 'pretty',
      reason: 'chosen',
    });
    const forced = { ...DEFAULT_REFORMAT_SETTINGS, mode: 'pretty', format: 'xml' } as const;
    expect(planReformat(forced, { a: null, b: null }, notMinified, 0)).toMatchObject({ format: 'xml' });
  });

  it('needs one format on both sides', () => {
    expect(planReformat(DEFAULT_REFORMAT_SETTINGS, { a: 'json', b: 'xml' }, { a: true, b: true }, 0)).toMatchObject({
      applied: 'off',
      reason: 'formats-differ',
    });
    expect(planReformat(DEFAULT_REFORMAT_SETTINGS, { a: 'json', b: 'json5' }, { a: true, b: false }, 0)).toMatchObject({
      format: 'json5',
      applied: 'pretty',
    });
    expect(planReformat(DEFAULT_REFORMAT_SETTINGS, { a: null, b: null }, notMinified, 0).reason).toBe('no-format');
  });

  it('pretty-prints instead of canonical above the size limit', () => {
    const plan = planReformat({ ...DEFAULT_REFORMAT_SETTINGS, mode: 'canonical' }, both, notMinified, 26 * 1024 * 1024);
    expect(plan.applied).toBe('pretty');
    expect(plan.notes[0]).toContain('above 25 MB');
  });
});

describe('format detection', () => {
  it('goes by the extension first', () => {
    expect(detectFormat('data.JSON', 'not json at all')).toBe('json');
    expect(detectFormat('settings.jsonc', '')).toBe('json5');
    expect(detectFormat('feed.rss', '')).toBe('xml');
    expect(detectFormat('log.ndjson', '{"a":1}\n{"a":2}')).toBeNull();
  });

  it('else looks at the content', () => {
    expect(detectFormat('pasted text (A)', '  {"a": 1}')).toBe('json');
    expect(detectFormat('x.txt', '[1, 2]')).toBe('json');
    expect(detectFormat('x.txt', '[ {"a": 1} ]')).toBe('json');
    expect(detectFormat('settings.ini', '[section]\nkey=value')).toBeNull();
    expect(detectFormat('x', '// config\n/* more */ {a: 1}')).toBe('json');
    expect(detectFormat('x', '<?xml version="1.0"?><a/>')).toBe('xml');
    expect(detectFormat('x', '<root><a/></root>')).toBe('xml');
    expect(detectFormat('x', '<!DOCTYPE html><html></html>')).toBeNull();
    expect(detectFormat('x', 'plain text')).toBeNull();
  });

  it('tells minified from readable', () => {
    expect(looksMinified(MINIFIED_JSON)).toBe(true);
    expect(looksMinified(PRETTY_JSON)).toBe(false);
    expect(looksMinified('{"a": 1}\n')).toBe(false);
    expect(looksMinified(`{"long": "${'x'.repeat(1200)}",\n"b": 1}`)).toBe(true);
  });
});
