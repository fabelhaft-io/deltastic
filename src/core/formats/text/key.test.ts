import { describe, expect, it } from 'vitest';
import { EOL } from './lines.ts';
import { hashLine, isSpace, KeyHash, LongLineKey, type LineKeyOptions } from './key.ts';

const OPTIONS: LineKeyOptions[] = (['exact', 'trailing', 'all'] as const).flatMap((whitespace) =>
  [false, true].flatMap((ignoreCase) =>
    [false, true].map((ignoreLineEndings) => ({ whitespace, ignoreCase, ignoreLineEndings })),
  ),
);

/** The hash of a whole line, as the index computes it for normal lines. */
function whole(line: string, eol: number, options: LineKeyOptions): string {
  const out = new Uint32Array(2);
  hashLine(line, eol, options, new KeyHash(), out);
  return `${out[0]}:${out[1]}`;
}

/** The hash of the same line fed in pieces of `size` characters, as for very long lines. */
function pieced(line: string, eol: number, options: LineKeyOptions, size: number, caseRun?: number): string {
  const out = new Uint32Array(2);
  const key = new LongLineKey(options, new KeyHash(), caseRun);
  for (let i = 0; i < line.length; i += size) {
    key.push(line.slice(i, i + size));
  }
  key.end(eol, out);
  return `${out[0]}:${out[1]}`;
}

describe('line keys', () => {
  it('sees whitespace as a regular expression does', () => {
    for (let c = 0; c <= 0xffff; c++) {
      expect(isSpace(c), `U+${c.toString(16)}`).toBe(/\s/u.test(String.fromCharCode(c)));
    }
  });

  it('hashes a line fed in pieces exactly like the whole line, for every option', () => {
    let seed = 7;
    const random = (n: number) => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return Math.floor((seed / 0x7fffffff) * n);
    };
    const alphabet = ['a', 'Σ', 'Α', ' ', '\t', ' ', '.', ':', "'", '1', ',', 'İ', '𐐀', 'ẞ', 'x'];
    const lines = [
      'ΑΣ ΒΣ.ΓΣ:ΔΣ',
      '  Hello World  \t',
      'a b　 ',
      '😀 ẞ İstanbul ΣΑΣ',
      `${'x'.repeat(30)}   `,
      '   ',
      '',
      'ΟΔΟΣΣ',
      ...Array.from({ length: 40 }, () => Array.from({ length: random(40) }, () => alphabet[random(15)]).join('')),
    ];
    for (const options of OPTIONS) {
      for (const line of lines) {
        const expected = whole(line, EOL.CRLF, options);
        for (const size of [1, 2, 3, 5, 1000]) {
          expect(pieced(line, EOL.CRLF, options, size), `${JSON.stringify(line)} ${JSON.stringify(options)}`).toBe(
            expected,
          );
        }
      }
    }
  });

  it('cuts a long run without case boundaries by its text only, so equal lines keep equal hashes', () => {
    const options: LineKeyOptions = { whitespace: 'exact', ignoreCase: true, ignoreLineEndings: true };
    const line = 'ΑΣΒΣΓ𐐀ΣΔΣ'.repeat(5);
    const first = pieced(line, EOL.LF, options, 1, 4);
    for (const size of [2, 3, 7, 50]) {
      expect(pieced(line, EOL.LF, options, size, 4)).toBe(first);
    }
  });
});
