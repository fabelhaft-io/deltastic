import { describe, expect, it } from 'vitest';
import { alignLines, createCsvFormatter, CsvTokenizer, detectDelimiter, scanCsv, type CsvOptions } from './csv.ts';
import { ReformatError } from './output.ts';

function format(text: string, options: Partial<CsvOptions> = {}, chunk = 0) {
  const sink = createCsvFormatter({ delimiter: ',', output: ',', layout: 'records', indent: 2, ...options });
  if (chunk > 0) {
    for (let i = 0; i < text.length; i += chunk) {
      sink.push(text.slice(i, i + chunk));
    }
  } else {
    sink.push(text);
  }
  return { ...sink.end(), widths: sink.widths };
}

const lines = (text: string, options: Partial<CsvOptions> = {}) => format(text, options).lines;

describe('CSV records', () => {
  it('writes one record per line, quoting only where needed', () => {
    expect(lines('a,"b",c\r\n"x,y","say ""hi""",\n')).toEqual(['a,b,c', '"x,y","say ""hi""",']);
  });

  it('shows line breaks inside fields as a mark', () => {
    const result = format('id,note\n1,"first\r\nsecond\nthird"\n2,plain\n');
    expect(result.lines).toEqual(['id,note', '1,first⏎second⏎third', '2,plain']);
    expect(result.notes).toEqual(['line breaks inside 1 field shown as ⏎']);
  });

  it('writes another delimiter, so ";" and "," files compare alike', () => {
    expect(lines('name;price\nTea;"1,50"\n', { delimiter: ';' })).toEqual(['name,price', 'Tea,"1,50"']);
    expect(lines('name\tprice\nTea\t1,50\n', { delimiter: '\t', output: ';' })).toEqual(['name;price', 'Tea;1,50']);
  });

  it('keeps blank lines, a missing final line break and a trailing empty field', () => {
    expect(lines('a,b\n\nc,d')).toEqual(['a,b', '', 'c,d']);
    expect(lines('a,b,\n')).toEqual(['a,b,']);
    expect(lines('')).toEqual([]);
  });

  it('is lenient like spreadsheet programs', () => {
    // a quote inside an unquoted field is text; text after a closing quote is kept
    expect(lines('5" screen,"a"b\n')).toEqual(['"5"" screen",ab']);
  });

  it('counts lines alike however a CRLF inside quotes is split into chunks', () => {
    const text = 'a\r\n"x\r\ny\rz"\r\nb\r\n';
    const recordLines = (chunk: number) => {
      const found: number[] = [];
      const tokenizer = new CsvTokenizer(',', (_, line) => found.push(line));
      for (let i = 0; i < text.length; i += chunk) {
        tokenizer.push(text.slice(i, i + chunk));
      }
      tokenizer.end();
      return found;
    };
    for (const chunk of [text.length, 1, 2, 3, 4, 5]) {
      expect(recordLines(chunk), `chunk ${chunk}`).toEqual([1, 2, 5]);
    }
  });

  it('does not depend on how the input is split into chunks', () => {
    const text = 'h1,h2,h3\r\n"a\r\nb",c,"d ""e"""\r\n,,\rlast,"x,y",z';
    const whole = format(text).lines;
    for (const chunk of [1, 2, 3, 5]) {
      expect(format(text, {}, chunk).lines, `chunk ${chunk}`).toEqual(whole);
    }
  });

  it('reports a quoted field that never ends, where it starts', () => {
    try {
      format('a,b\nc,"d\ne,f\n', {}, 3);
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(ReformatError);
      expect((error as Error).message).toBe('line 2, column 3: quoted field is not closed');
    }
  });
});

describe('CSV layouts', () => {
  it('aligns columns with common widths', () => {
    const a = format('id,name,price\n1,Anna,12.50\n', { layout: 'aligned' });
    const b = format('id,name,price\n1,Annabelle,12.50\n', { layout: 'aligned' });
    const widths = a.widths.map((width, i) => Math.max(width, b.widths[i] ?? 0));
    alignLines(a.lines, widths, ',');
    alignLines(b.lines, widths, ',');
    expect(a.lines).toEqual(['id, name,      price', '1,  Anna,      12.50']);
    expect(b.lines).toEqual(['id, name,      price', '1,  Annabelle, 12.50']);
  });

  it('writes one field per line, named by the header', () => {
    const result = format('id,name,price\n1,Anna,12.50\n2,"Bob\nJr.",\n', { layout: 'fields' });
    expect(result.lines).toEqual([
      'columns: id,name,price',
      'id: 1',
      '  name: Anna',
      '  price: 12.50',
      'id: 2',
      '  name: Bob⏎Jr.',
      '  price:',
    ]);
    expect(result.notes).toContain('the first row holds the column names');
  });

  it('numbers the columns without a header row', () => {
    expect(lines('1,Anna\n2,Bob\n', { layout: 'fields', indent: 4 })).toEqual([
      'column 1: 1',
      '    column 2: Anna',
      'column 1: 2',
      '    column 2: Bob',
    ]);
  });

  it('takes a first row starting with a date or time for data', () => {
    expect(lines('2024-03-31,Anna\n2024-04-01,Bob\n', { layout: 'fields' })[0]).toBe('column 1: 2024-03-31');
    expect(lines('8:15 PM,Anna\n', { layout: 'fields' })[0]).toBe('column 1: 8:15 PM');
  });
});

describe('CSV detection', () => {
  it('finds the delimiter that splits the records alike', () => {
    expect(detectDelimiter('a,b,c\n1,2,3\n4,5,6\n')).toBe(',');
    expect(detectDelimiter('name;price\nTea;1,50\nCake;2,75\n')).toBe(';');
    expect(detectDelimiter('a\tb\n1\t2\n')).toBe('\t');
    expect(detectDelimiter('a|b|c\n1|2|3\n')).toBe('|');
    expect(detectDelimiter('Hello, world.\nNo commas here\nOne, two, three, four\n')).toBeNull();
    expect(detectDelimiter('just one column\nof text\n')).toBeNull();
  });

  it('counts quoted fields right and notices line breaks in them', () => {
    expect(scanCsv('a,"b,c",d\n"x\ny",2,3\n', ',', 10)).toEqual({ counts: [3, 3], quotedBreak: true });
    expect(scanCsv('5" screen,b\n', ',', 10)).toEqual({ counts: [2], quotedBreak: false });
  });
});
