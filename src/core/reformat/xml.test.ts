import { describe, expect, it } from 'vitest';
import { ReformatError } from './output.ts';
import { createXmlFormatter, type XmlOptions } from './xml.ts';

function format(text: string, options: Partial<XmlOptions> = {}, chunk = 0): string[] {
  const sink = createXmlFormatter({ mode: 'pretty', indent: 2, attributesPerLine: false, ...options });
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

const MINIFIED =
  '<?xml version="1.0"?><!-- people --><list kind="a"><person id="1"><name>Anna</name><empty></empty><br/></person></list>';

describe('XML pretty-print', () => {
  it('puts one element per line and keeps text-only elements on one', () => {
    expect(format(MINIFIED)).toEqual([
      '<?xml version="1.0"?>',
      '<!-- people -->',
      '<list kind="a">',
      '  <person id="1">',
      '    <name>Anna</name>',
      '    <empty></empty>',
      '    <br/>',
      '  </person>',
      '</list>',
    ]);
  });

  it('gives the same lines for minified and indented input', () => {
    const indented = `<?xml version="1.0"?>\n<!-- people -->\n<list   kind="a" >\n\t<person id="1">\n    <name>Anna</name>\n<empty>\n</empty>\n <br />\n  </person>\n</list>\n`;
    expect(format(indented)).toEqual(format(MINIFIED));
  });

  it('does not depend on how the input is split into chunks', () => {
    const text = `<!DOCTYPE r [ <!ENTITY e "x>y"> ]><r a='1 > 0'><![CDATA[a]]b]]><?pi x?><!-- c-->t</r>`;
    const whole = format(text);
    for (const chunk of [1, 2, 3, 5, 8]) {
      expect(format(text, {}, chunk)).toEqual(whole);
    }
  });

  it('writes mixed content and xml:space="preserve" as it is', () => {
    expect(format('<doc><p>Hello <b>you</b> there</p><pre xml:space="preserve">  a\n  <i>b</i></pre></doc>')).toEqual([
      '<doc>',
      '  <p>Hello <b>you</b> there</p>',
      '  <pre xml:space="preserve">  a',
      '  <i>b</i></pre>',
      '</doc>',
    ]);
    // element, then text
    expect(format('<a><b/>tail<c/></a>')).toEqual(['<a>', '  <b/>', '  tail<c/></a>']);
  });

  it('puts attributes on lines of their own if asked', () => {
    expect(format('<a x="1" y="2"><b z="3"/></a>', { attributesPerLine: true })).toEqual([
      '<a',
      '  x="1"',
      '  y="2">',
      '  <b z="3"/>',
      '</a>',
    ]);
  });
});

describe('XML syntax errors', () => {
  it('reports a mismatched end tag with its position', () => {
    const error = errorOf('<a>\n  <b>x</c>\n</a>');
    expect(error.message).toBe('line 2, column 7: end tag </c> does not match <b> from line 2');
  });

  it('finds unclosed elements, unterminated tokens and bad attributes', () => {
    expect(errorOf('<a><b></b>').message).toContain('element <a> from line 1 is not closed');
    expect(errorOf('<a><!-- x</a>').message).toContain('unterminated comment');
    expect(errorOf('<a x="1></a>').message).toContain('unterminated tag');
    expect(errorOf('<a x></a>').message).toContain('attribute "x" has no value');
    expect(errorOf('<a <b>').message).toBe('line 1, column 4: unexpected "<" in a tag (missing ">"?)');
    expect(errorOf('</a>').message).toContain('without a start tag');
    // `<!-->` is no complete comment, however the input is cut
    for (const chunk of [1, 3, 4, 5]) {
      expect(() => format('<a><!-->x</a>', {}, chunk)).toThrow('unterminated comment');
    }
  });
});

describe('canonical XML', () => {
  it('sorts attributes, unifies quotes, decodes references and collapses empty elements', () => {
    expect(
      format(`<r b='2' xmlns:x="u" a="&#65;&amp;&lt;&foo;"><e></e><t>&#x41;&gt;<![CDATA[<&>]]></t></r>`, {
        mode: 'canonical',
      }),
    ).toEqual(['<r xmlns:x="u" a="A&amp;&lt;&foo;" b="2">', '  <e/>', '  <t>A&gt;&lt;&amp;&gt;</t>', '</r>']);
  });

  it('gives the same lines for differently written equal documents', () => {
    const a = `<r y='1' x="&#x32;"><a></a><b>&#65;</b></r>`;
    const b = `<r x="2" y="1">\n  <a/>\n  <b>A</b>\n</r>`;
    expect(format(a, { mode: 'canonical' })).toEqual(format(b, { mode: 'canonical' }));
  });

  it('normalizes line breaks in text and attribute values (CRLF files give the lines of LF files)', () => {
    const lf = '<r a="x\ny"><t>l1\nl2</t><c><![CDATA[c\nd]]></c></r>';
    const canonical = format(lf, { mode: 'canonical' });
    expect(format(lf.replaceAll('\n', '\r\n'), { mode: 'canonical' })).toEqual(canonical);
    expect(format(lf.replaceAll('\n', '\r'), { mode: 'canonical' })).toEqual(canonical);
    expect(canonical[0]).toBe('<r a="x y">');
  });
});
