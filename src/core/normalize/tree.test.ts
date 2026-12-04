import { describe, expect, it } from 'vitest';
import { formatArrayRules, parseArrayRules, parseIgnorePaths } from './tree.ts';

describe('typed tree options', () => {
  it('parses array rules', () => {
    const { rules, error } = parseArrayRules('/items by id; /tags as set\n/orders/*/lines by sku ;/rows by position');
    expect(error).toBeNull();
    expect(rules).toEqual([
      { path: '/items', mode: 'key', key: 'id' },
      { path: '/tags', mode: 'set' },
      { path: '/orders/*/lines', mode: 'key', key: 'sku' },
      { path: '/rows', mode: 'position' },
    ]);
    expect(parseArrayRules(formatArrayRules(rules)).rules).toEqual(rules);
    // the root array
    expect(parseArrayRules(' by id').rules).toEqual([{ path: '', mode: 'key', key: 'id' }]);
  });

  it('explains wrong array rules', () => {
    expect(parseArrayRules('/items id').error).toContain('write "/path by key"');
    expect(parseArrayRules('items by id').error).toContain('"items by id"');
  });

  it('parses ignored paths', () => {
    expect(parseIgnorePaths('/meta, /items/*/updated\n')).toEqual({
      paths: ['/meta', '/items/*/updated'],
      error: null,
    });
    expect(parseIgnorePaths('meta').error).toContain('"meta" is no JSON Pointer');
  });
});
