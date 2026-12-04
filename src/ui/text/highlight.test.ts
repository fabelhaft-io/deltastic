import { describe, expect, it } from 'vitest';
import { findAll, pieces, type Piece } from './highlight.ts';

const show = (result: Piece[]) =>
  result.map((piece) => (piece.hit ? `[${piece.text}]` : piece.text) + (piece.changed ? '*' : '')).join('|');

describe('findAll', () => {
  it('finds non-overlapping matches, ignoring case if asked', () => {
    expect(findAll('aaaa', { query: 'aa', caseSensitive: true })).toEqual([0, 2]);
    expect(findAll('Foo foo', { query: 'FOO', caseSensitive: false })).toEqual([0, 4]);
    expect(findAll('Foo foo', { query: 'FOO', caseSensitive: true })).toEqual([]);
    expect(findAll('x', { query: '', caseSensitive: true })).toEqual([]);
  });
});

describe('pieces', () => {
  it('returns the parts unchanged without a search', () => {
    expect(show(pieces('plain', null))).toBe('plain');
    expect(show(pieces([{ text: 'a', changed: true }], { query: 'zzz', caseSensitive: true }))).toBe('a*');
  });

  it('marks hits in plain text', () => {
    expect(show(pieces('one two one', { query: 'one', caseSensitive: true }))).toBe('[one]| two |[one]');
  });

  it('cuts at word-diff and hit boundaries, also for hits across parts', () => {
    const parts = [
      { text: 'price: ', changed: false },
      { text: '30', changed: true },
      { text: ', x', changed: false },
    ];
    expect(show(pieces(parts, { query: ': 3', caseSensitive: true }))).toBe('price|[: ]|[3]*|0*|, x');
  });
});
