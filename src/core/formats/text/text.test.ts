import { describe, expect, it } from 'vitest';
import { immediateContext } from '../../model/task.ts';
import { EOL, LineSplitter, splitLines } from './lines.ts';
import { lineEndingStyle, readText, sniff } from './read.ts';

describe('LineSplitter', () => {
  it('splits on LF, CRLF and CR and records the line ending', () => {
    const { lines, eols } = splitLines('a\nb\r\nc\rd');
    expect(lines).toEqual(['a', 'b', 'c', 'd']);
    expect([...eols]).toEqual([EOL.LF, EOL.CRLF, EOL.CR, EOL.NONE]);
  });

  it('does not create an empty last line after a final newline', () => {
    expect(splitLines('a\n').lines).toEqual(['a']);
    expect(splitLines('').lines).toEqual([]);
    expect(splitLines('\n').lines).toEqual(['']);
    expect(splitLines('\n\n').lines).toEqual(['', '']);
  });

  it('gives the same result however the text is chunked, also with CRLF split across chunks', () => {
    const text = 'one\r\ntwo\rthree\n\r\nfour\r\rfive';
    const expected = splitLines(text);
    for (let size = 1; size <= text.length; size++) {
      const splitter = new LineSplitter();
      for (let i = 0; i < text.length; i += size) {
        splitter.push(text.slice(i, i + size));
      }
      const result = splitter.end();
      expect(result.lines, `chunk size ${size}`).toEqual(expected.lines);
      expect([...result.eols], `chunk size ${size}`).toEqual([...expected.eols]);
    }
  });

  it('handles a very long single line in many chunks', () => {
    const splitter = new LineSplitter();
    for (let i = 0; i < 1000; i++) {
      splitter.push('x'.repeat(1000));
    }
    const { lines } = splitter.end();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toHaveLength(1_000_000);
  });

  it('passes on the pieces of lines above a length instead of joining them', () => {
    const text = 'short\r\n' + 'x'.repeat(50) + 'y\n' + 'z'.repeat(30) + '\rlast' + 'w'.repeat(40);
    const expected = splitLines(text);
    for (const size of [1, 3, 7, 100]) {
      const lines: string[] = [];
      const eols: number[] = [];
      let pieces: string[] = [];
      let longest = 0;
      const splitter = new LineSplitter(
        (line, eol, pieced) => {
          longest = Math.max(longest, line.length);
          lines.push(pieced ? pieces.join('') + line : line);
          eols.push(eol);
          pieces = [];
        },
        {
          chars: 10,
          onPiece: (piece) => {
            longest = Math.max(longest, piece.length);
            pieces.push(piece);
          },
        },
      );
      for (let i = 0; i < text.length; i += size) {
        splitter.push(text.slice(i, i + size));
      }
      splitter.end();
      expect(lines, `chunk size ${size}`).toEqual(expected.lines);
      expect(eols).toEqual([...expected.eols]);
      // nothing longer than the limit plus one chunk is ever handed over
      expect(longest).toBeLessThanOrEqual(10 + size);
    }
  });
});

describe('readText', () => {
  const read = (parts: BlobPart[], chunkSize = 4) =>
    readText(new Blob(parts), immediateContext(), 'read', chunkSize).then((result) => {
      if (result.kind !== 'text') {
        throw new Error('expected text');
      }
      return result.file;
    });

  it('reads UTF-8, also with multi-byte characters split across chunks', async () => {
    const file = await read(['grüße\nÜber ✓\n']);
    expect(file.encoding).toBe('utf-8');
    expect(file.bom).toBe(false);
    expect(file.lines).toEqual(['grüße', 'Über ✓']);
  });

  it('recognizes and removes a UTF-8 BOM', async () => {
    const file = await read([new Uint8Array([0xef, 0xbb, 0xbf]), 'a\nb']);
    expect(file).toMatchObject({ encoding: 'utf-8', bom: true, lines: ['a', 'b'] });
  });

  it('reads UTF-16 LE and BE with BOM', async () => {
    const le = new Uint8Array([0xff, 0xfe, 0x61, 0x00, 0x0a, 0x00, 0xe4, 0x00]);
    const be = new Uint8Array([0xfe, 0xff, 0x00, 0x61, 0x00, 0x0a, 0x00, 0xe4]);
    expect(await read([le])).toMatchObject({ encoding: 'utf-16le', bom: true, lines: ['a', 'ä'] });
    expect(await read([be])).toMatchObject({ encoding: 'utf-16be', bom: true, lines: ['a', 'ä'] });
  });

  it('falls back to windows-1252 for invalid UTF-8', async () => {
    // "Grüße" in windows-1252, plus the euro sign (0x80)
    const file = await read([new Uint8Array([0x47, 0x72, 0xfc, 0xdf, 0x65, 0x20, 0x80])]);
    expect(file.encoding).toBe('windows-1252');
    expect(file.lines).toEqual(['Grüße €']);
  });

  it('treats files with NUL bytes as binary', async () => {
    const result = await readText(
      new Blob([new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00])]),
      immediateContext(),
      'read',
    );
    expect(result).toEqual({ kind: 'binary', sizeBytes: 6 });
    expect(sniff(new Uint8Array([0x61, 0x62])).binary).toBe(false);
  });
});

describe('lineEndingStyle', () => {
  it('finds the dominant style', () => {
    expect(lineEndingStyle(splitLines('a\nb\nc').eols)).toBe('LF');
    expect(lineEndingStyle(splitLines('a\r\nb\r\n').eols)).toBe('CRLF');
    expect(lineEndingStyle(splitLines('a\r\nb\nc\rd\n').eols)).toBe('mixed');
    expect(lineEndingStyle(splitLines('abc').eols)).toBe('none');
  });
});
