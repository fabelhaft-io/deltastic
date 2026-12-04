import { describe, expect, it } from 'vitest';
import { canonicalNumber, createJsonFormatter, decodeString } from './json.ts';
import { MAX_INDENT_DEPTH, ReformatError, type Indent } from './output.ts';

function format(text: string, mode: 'pretty' | 'canonical' = 'pretty', indent: Indent = 2, chunk = 0): string[] {
  const sink = createJsonFormatter(mode, indent);
  if (chunk > 0) {
    for (let i = 0; i < text.length; i += chunk) {
      sink.push(text.slice(i, i + chunk));
    }
  } else {
    sink.push(text);
  }
  return sink.end().lines;
}

function errorOf(text: string): ReformatError {
  try {
    format(text);
  } catch (error) {
    if (error instanceof ReformatError) {
      return error;
    }
    throw error;
  }
  throw new Error('no error');
}

describe('JSON pretty-print', () => {
  it('puts one value per line', () => {
    expect(format('{"a":1,"b":[true,null,"x"],"c":{}}')).toEqual([
      '{',
      '  "a": 1,',
      '  "b": [',
      '    true,',
      '    null,',
      '    "x"',
      '  ],',
      '  "c": {}',
      '}',
    ]);
  });

  it('gives the same lines for minified and pretty input', () => {
    const pretty = '{\n    "name" : "x",\n\t"list": [ 1, 2 ],\n  "empty": [ ]\n}\n';
    expect(format(pretty)).toEqual(format('{"name":"x","list":[1,2],"empty":[]}'));
  });

  it('does not depend on how the input is split into chunks', () => {
    const text = '{"key with \\"quotes\\"": [1.5e10, -0, "a\\\\b"], /* c */ "x": -Infinity, // end\n "y": 0x1F}';
    const whole = format(text);
    for (const chunk of [1, 2, 3, 7]) {
      expect(format(text, 'pretty', 2, chunk)).toEqual(whole);
    }
  });

  it('keeps numbers, escapes and key order as written', () => {
    expect(format('{"b":1.0,"a":"\\u00e9"}')).toEqual(['{', '  "b": 1.0,', '  "a": "\\u00e9"', '}']);
  });

  it('formats JSON5 and keeps comments', () => {
    expect(format("// head\n{a:1, 'b':'x', /* note */ c:[1,2,],}")).toEqual([
      '// head',
      '{',
      '  a: 1,',
      "  'b': 'x',",
      '  /* note */ c: [',
      '    1,',
      '    2,',
      '  ],',
      '}',
    ]);
  });

  it('indents with tabs or four spaces', () => {
    expect(format('[[1]]', 'pretty', 'tab')).toEqual(['[', '\t[', '\t\t1', '\t]', ']']);
    expect(format('{"a":1}', 'pretty', 4)).toEqual(['{', '    "a": 1', '}']);
  });

  it('handles a scalar document and an empty one', () => {
    expect(format(' "x" ')).toEqual(['"x"']);
    expect(format('')).toEqual([]);
  });

  it('formats deep nesting without recursion and with bounded indentation', () => {
    const depth = 50_000;
    const lines = format('['.repeat(depth) + ']'.repeat(depth), 'canonical');
    expect(lines).toHaveLength(2 * depth - 1);
    expect(Math.max(...lines.map((line) => line.length))).toBe(2 * MAX_INDENT_DEPTH + 2);
  });
});

describe('JSON syntax errors', () => {
  it('reports line and column', () => {
    const error = errorOf('{\n  "a": 1\n  "b": 2\n}');
    expect(error.line).toBe(3);
    expect(error.column).toBe(3);
    expect(error.message).toBe('line 3, column 3: expected "," or "}", found a string');
  });

  it('finds unterminated strings, bad numbers and a missing end', () => {
    expect(errorOf('["abc').message).toContain('unterminated string');
    expect(errorOf('[1.2.3]').message).toContain('invalid number "1.2.3"');
    expect(errorOf('{"a":').message).toContain('unexpected end of the document, expected a value');
    expect(errorOf('[1] [2]').message).toContain('expected the end of the document');
    expect(errorOf('[undefined]').message).toContain('not a JSON value');
    expect(errorOf('[1 # 2]').message).toBe('line 1, column 4: unexpected character "#"');
    expect(errorOf('{"a"}').message).toContain('expected ":"');
  });
});

describe('canonical JSON', () => {
  it('sorts keys at every level, but never arrays', () => {
    expect(format('{"b":{"z":1,"a":2},"a":[3,1,2]}', 'canonical')).toEqual([
      '{',
      '  "a": [',
      '    3,',
      '    1,',
      '    2',
      '  ],',
      '  "b": {',
      '    "a": 2,',
      '    "z": 1',
      '  }',
      '}',
    ]);
  });

  it('gives the same lines for differently written equal documents', () => {
    const a = "{b: 1.0, 'a': '\\u00e9', c: 0x10, d: [1e2,], /* x */}";
    const b = '{"a":"é","b":1,"c":16,"d":[100]}';
    expect(format(a, 'canonical')).toEqual(format(b, 'canonical'));
  });

  it('keeps duplicate keys in their order and notes dropped comments', () => {
    const sink = createJsonFormatter('canonical', 2);
    sink.push('{"b":1, "a":1, "b":2 // c\n}');
    const result = sink.end();
    expect(result.lines).toEqual(['{', '  "a": 1,', '  "b": 1,', '  "b": 2', '}']);
    expect(result.notes).toEqual(['1 comment dropped']);
  });

  it('normalizes numbers exactly', () => {
    const cases: [string, string][] = [
      ['1.0', '1'],
      ['10e-1', '1'],
      ['-0', '0'],
      ['-0.0e5', '0'],
      ['0.50', '0.5'],
      ['.5', '0.5'],
      ['+5.', '5'],
      ['1e21', '1e+21'],
      ['1e20', '100000000000000000000'],
      ['0.000001', '0.000001'],
      ['1e-7', '1e-7'],
      ['123.456e-10', '1.23456e-8'],
      ['12345678901234567890123', '1.2345678901234567890123e+22'],
      ['0x1F', '31'],
      ['-0xff', '-255'],
      ['-Infinity', '-Infinity'],
      ['NaN', 'NaN'],
    ];
    for (const [input, expected] of cases) {
      expect(canonicalNumber(input), input).toBe(expected);
    }
  });

  it('decodes JSON5 string escapes', () => {
    expect(
      decodeString(String.raw`'a\'b\x41B\n\
c'`),
    ).toBe("a'bAB\nc");
  });
});
