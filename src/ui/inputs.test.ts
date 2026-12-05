import { describe, expect, it } from 'vitest';
import { sameInput, slotInput, textInfo } from './inputs.ts';

describe('inputs', () => {
  it('describes a pasted text by its lines and UTF-8 bytes', () => {
    expect(textInfo('one line')).toBe('1 line · 8 B');
    expect(textInfo('a\nb\n')).toBe('2 lines · 4 B');
    expect(textInfo('ä\n'.repeat(1000))).toBe('1,000 lines · 3 KB');
  });

  it('takes empty text as no input, and compares files by identity', () => {
    expect(slotInput({ mode: 'text', file: null, text: '' })).toBeNull();
    const file = new File(['x'], 'x.txt');
    expect(sameInput({ kind: 'file', file }, { kind: 'file', file })).toBe(true);
    expect(sameInput({ kind: 'file', file }, { kind: 'file', file: new File(['x'], 'x.txt') })).toBe(false);
    expect(sameInput({ kind: 'text', text: 'x' }, { kind: 'text', text: 'x' })).toBe(true);
  });
});
