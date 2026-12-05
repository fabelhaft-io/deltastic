import { describe, expect, it } from 'vitest';
import {
  compareIndexedFiles,
  compareTextFiles,
  DEFAULT_TEXT_DIFF_OPTIONS,
  type TextDiffOptions,
} from '../../diff/text/compare.ts';
import { TextLayout } from '../../diff/text/layout.ts';
import { TextSearch } from '../../diff/text/search.ts';
import { diffSequences } from '../../diff/sequence.ts';
import { immediateContext } from '../../model/task.ts';
import { indexText, internHashes } from './indexed.ts';
import { readText } from './read.ts';
import { IndexedLines, type ReadLimits } from './source.ts';

const ctx = immediateContext();

async function readBack(blob: Blob, chunkSize?: number) {
  const result = await indexText(blob, DEFAULT_TEXT_DIFF_OPTIONS, ctx, 'read', chunkSize);
  if (result.kind !== 'text') {
    throw new Error('binary');
  }
  const lines = new IndexedLines(blob, result.index);
  const all: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    all.push(await lines.line(i));
  }
  return { index: result.index, lines, all };
}

async function readInMemory(blob: Blob) {
  const result = await readText(blob, ctx, 'read');
  if (result.kind !== 'text') {
    throw new Error('binary');
  }
  return result.file;
}

const utf16le = (text: string) => {
  const bytes = new Uint8Array(2 + text.length * 2);
  bytes.set([0xff, 0xfe]);
  for (let i = 0; i < text.length; i++) {
    bytes[2 + 2 * i] = text.charCodeAt(i) & 0xff;
    bytes[3 + 2 * i] = text.charCodeAt(i) >> 8;
  }
  return new Blob([bytes]);
};

describe('index mode: the line index', () => {
  const samples: Array<[string, Blob]> = [
    ['UTF-8 with multi-byte characters', new Blob(['größe\r\n日本語\n😀 emoji\rlast without newline'])],
    ['UTF-8 with a byte order mark', new Blob([new Uint8Array([0xef, 0xbb, 0xbf]), 'a\nb\n'])],
    ['a U+FEFF inside the text', new Blob(['a\n﻿b\n'])],
    ['UTF-16 with a byte order mark', utf16le('one\r\ntwo ü\n')],
    ['invalid UTF-8: windows-1252', new Blob([new Uint8Array([0x61, 0xe4, 0x0a, 0x80, 0x62, 0x0d, 0x0a])])],
    ['empty lines and a final newline', new Blob(['\n\n\r\n\nx\n'])],
    ['an empty file', new Blob([])],
    // invalid bytes are decoded as U+FFFD (one character for any number of bytes): offsets come from the bytes
    [
      'UTF-8 with a byte order mark and an invalid byte',
      new Blob([new Uint8Array([0xef, 0xbb, 0xbf, 0x61, 0xff, 0x62, 0x0a, 0x63, 0x0a])]),
    ],
    [
      'UTF-8 with a byte order mark and a cut-off character at the end',
      new Blob([new Uint8Array([0xef, 0xbb, 0xbf, 0x61, 0x0a, 0xe2, 0x82])]),
    ],
    [
      'UTF-8 with a byte order mark and a cut-off character before a CR',
      new Blob([new Uint8Array([0xef, 0xbb, 0xbf, 0xe2, 0x82, 0x0d, 0x0a, 0x61])]),
    ],
    ['UTF-16 of odd length', new Blob([new Uint8Array([0xff, 0xfe, 0x61, 0, 0x0a, 0, 0x62])])],
    ['UTF-16 of odd length ending with CR', new Blob([new Uint8Array([0xff, 0xfe, 0x61, 0, 0x0d, 0, 0x62])])],
    ['UTF-16 with a lone surrogate', new Blob([new Uint8Array([0xff, 0xfe, 0x3d, 0xd8, 0x0d, 0, 0x0a, 0, 0x62, 0])])],
    ['UTF-16 big endian', new Blob([new Uint8Array([0xfe, 0xff, 0, 0x61, 0, 0x0d, 0, 0x0d, 0, 0x0a, 0x30, 0x42])])],
  ];
  for (const [name, blob] of samples) {
    it(`reads back exactly the lines a full read finds: ${name}`, async () => {
      const file = await readInMemory(blob);
      // tiny chunks split CRLF and multi-byte characters
      for (const chunkSize of [1 << 20, 3, 2, 1]) {
        const { index, all } = await readBack(blob, chunkSize);
        expect(all).toEqual(file.lines);
        expect([...index.eols]).toEqual([...file.eols]);
        expect(index.encoding).toBe(file.encoding);
        expect(index.offsets.at(-1)).toBe(blob.size);
      }
    });
  }

  it('reads all lines in chunks, in order', async () => {
    const text = Array.from({ length: 5000 }, (_, i) => `line ${i} ${'x'.repeat(i % 50)}`).join('\n');
    const { lines } = await readBack(new Blob([text]));
    const chunks: string[] = [];
    for await (const chunk of lines.chunks(ctx)) {
      expect(chunk.from).toBe(chunks.length);
      chunks.push(...chunk.lines);
    }
    expect(chunks).toEqual(text.split('\n'));
  });

  it('gives equal lines one id and different lines different ids', async () => {
    const a = await indexText(new Blob(['x\ny\nx\nz\n']), DEFAULT_TEXT_DIFF_OPTIONS, ctx, 'A');
    const b = await indexText(new Blob(['y\nx\nw\n']), DEFAULT_TEXT_DIFF_OPTIONS, ctx, 'B');
    if (a.kind !== 'text' || b.kind !== 'text') {
      throw new Error('binary');
    }
    const { idsA, idsB, idCount } = await internHashes(a.index, b.index, ctx);
    expect(idsA[0]).toBe(idsA[2]);
    expect(idsA[0]).toBe(idsB[1]);
    expect(idsA[1]).toBe(idsB[0]);
    expect(new Set([idsA[0], idsA[1], idsA[3], idsB[2]]).size).toBe(4);
    expect(Math.max(...idsA, ...idsB)).toBeLessThan(idCount);
  });

  it('treats a NUL byte near the start as binary', async () => {
    expect(await indexText(new Blob([new Uint8Array([0x61, 0, 0x62])]), DEFAULT_TEXT_DIFF_OPTIONS, ctx, 'A')).toEqual({
      kind: 'binary',
    });
  });

  it('hashes very long lines in pieces, with the same hashes as whole lines', async () => {
    const text = `short\n${'Wort ΑΣ '.repeat(20)}  \r\n${'x'.repeat(100)}\rΣ\n${'y '.repeat(30)}`;
    const blob = new Blob([text]);
    for (const options of [
      DEFAULT_TEXT_DIFF_OPTIONS,
      { whitespace: 'trailing', ignoreCase: true, ignoreLineEndings: false },
      { whitespace: 'all', ignoreCase: true, ignoreLineEndings: true },
    ] as const) {
      const whole = await indexText(blob, options, ctx, 'read');
      // lines above 8 characters in pieces of at most 3 bytes
      const pieced = await indexText(blob, options, ctx, 'read', 3, 8);
      if (whole.kind !== 'text' || pieced.kind !== 'text') {
        throw new Error('binary');
      }
      expect([...pieced.index.hashLow]).toEqual([...whole.index.hashLow]);
      expect([...pieced.index.hashHigh]).toEqual([...whole.index.hashHigh]);
      expect([...pieced.index.offsets]).toEqual([...whole.index.offsets]);
      expect(pieced.index.longestLine).toBe(whole.index.longestLine);
      expect(whole.index.longestLine).toBe(162);
    }
  });
});

describe('index mode: reading lines back', () => {
  const limits: ReadLimits = { lineBytes: 16, readBytes: 40 };
  // the long lines end with multi-byte characters around the cut at 16 bytes
  const lines = ['one', `${'a'.repeat(14)}äb${'c'.repeat(20)}`, 'two', `${'b'.repeat(15)}ä end`, ...'abcdefghij'];
  const text = lines.join('\r\n');

  /** A blob that records the size of every read. */
  function recorded(blob: Blob) {
    const reads: number[] = [];
    const fake = {
      size: blob.size,
      slice: (start?: number, end?: number) => {
        reads.push((end ?? blob.size) - (start ?? 0));
        return blob.slice(start, end);
      },
    } as Blob;
    return { fake, reads };
  }

  async function indexed(blob: Blob) {
    const result = await indexText(blob, DEFAULT_TEXT_DIFF_OPTIONS, ctx, 'read');
    if (result.kind !== 'text') {
      throw new Error('binary');
    }
    return result.index;
  }

  it('reads a line only up to a number of bytes, cut after a whole character, and says how much is left', async () => {
    const blob = new Blob([text]);
    const { fake, reads } = recorded(blob);
    const source = new IndexedLines(fake, await indexed(blob), limits);
    const expected = lines.map((line) => (new TextEncoder().encode(line).length > 16 ? line.slice(0, 15) : line));
    expected[3] = 'b'.repeat(15);
    for (let i = 0; i < lines.length; i++) {
      expect(await source.line(i)).toBe(expected[i]);
    }
    expect(source.unread(0)).toBe(0);
    // 37 and 21 bytes, 16 of each read (an estimate: the cut-off half of "ä" counts as read)
    expect(source.unread(1)).toBe(21);
    expect(source.unread(3)).toBe(5);
    expect(Math.max(...reads)).toBeLessThanOrEqual(limits.readBytes);

    // runs and chunks: the same lines, each read bounded too
    const run: string[] = [];
    while (run.length < lines.length) {
      const part = await source.lines(run.length, lines.length);
      expect(part.length).toBeGreaterThan(0);
      run.push(...part);
    }
    expect(run).toEqual(expected);
    const chunked: string[] = [];
    for await (const chunk of source.chunks(ctx)) {
      chunked.push(...chunk.lines);
    }
    expect(chunked).toEqual(expected);
    expect(Math.max(...reads)).toBeLessThanOrEqual(limits.readBytes);
  });

  it('does not keep a failed read: the next request reads again', async () => {
    const blob = new Blob([text]);
    let fail = true;
    const flaky = {
      size: blob.size,
      slice: (start?: number, end?: number) => {
        if (fail) {
          fail = false;
          return { arrayBuffer: () => Promise.reject(new Error('NotReadableError')) } as Blob;
        }
        return blob.slice(start, end);
      },
    } as Blob;
    const source = new IndexedLines(flaky, await indexed(blob));
    await expect(source.line(0)).rejects.toThrow('NotReadableError');
    expect(await source.line(0)).toBe('one');
  });
});

describe('index mode: comparing', () => {
  const lines = Array.from({ length: 3000 }, (_, i) => `row ${i}\tvalue ${(i * 37) % 101}`);
  const changed = lines.flatMap((line, i) =>
    i % 400 === 7 ? [] : i % 300 === 5 ? [line, 'Inserted Line'] : i % 250 === 3 ? [`${line.toUpperCase()}  `] : [line],
  );
  const textA = `${lines.join('\n')}\n`;
  const textB = `${changed.join('\r\n')}\r\n`;

  const cases: Array<[string, Partial<TextDiffOptions>]> = [
    ['default options', {}],
    ['ignoring case and trailing whitespace', { ignoreCase: true, whitespace: 'trailing' }],
    ['with line endings counting', { ignoreLineEndings: false }],
  ];
  for (const [name, overrides] of cases) {
    it(`finds the same changes as the comparison in memory: ${name}`, async () => {
      const options = { ...DEFAULT_TEXT_DIFF_OPTIONS, ...overrides };
      const a = new Blob([textA]);
      const b = new Blob([textB]);
      const inMemory = await compareTextFiles(await readInMemory(a), await readInMemory(b), options, ctx);
      const indexed = await compareIndexedFiles(a, b, options, ctx);
      if (!indexed) {
        throw new Error('binary');
      }
      expect(indexed.blocks).toEqual(inMemory.blocks);
      expect({ ...indexed.summary, indexed: false }).toEqual(inMemory.summary);
      expect(indexed.summary.indexed).toBe(true);

      // the same rows, read back from the files
      const view = { mode: 'split' as const, context: 3, expanded: new Set<number>() };
      const layoutA = new TextLayout(indexed, view);
      const layoutB = new TextLayout(inMemory, view);
      expect(layoutA.totalRows).toBe(layoutB.totalRows);
      for (const from of [0, 100, layoutA.totalRows - 50]) {
        expect(await layoutA.rows(from, 50)).toEqual(await layoutB.rows(from, 50));
      }
      const searchA = await TextSearch.run(indexed, 'value 1', false, ctx);
      const searchB = await TextSearch.run(inMemory, 'value 1', false, ctx);
      expect(searchA.total).toBe(searchB.total);
    });
  }
});

describe('sequence diff with dense ids', () => {
  it('finds the same blocks with a typed array for unique elements as with a map', async () => {
    const a = Int32Array.from({ length: 200_000 }, (_, i) => (i * 7919) % 150_000);
    const b = Int32Array.from(a.filter((_, i) => i % 1000 !== 3).map((id, i) => (i % 777 === 1 ? 150_001 : id)));
    const withMap = await diffSequences(a, b, ctx);
    const dense = await diffSequences(a, b, ctx, { idCount: 150_002 });
    expect(dense).toEqual(withMap);
    expect(dense.blocks.length).toBeGreaterThan(100);
  });
});
