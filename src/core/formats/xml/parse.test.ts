import { describe, expect, it } from 'vitest';
import { diffTrees } from '../../diff/tree/diff.ts';
import { TreeView } from '../../diff/tree/view.ts';
import { compareTreeFiles } from '../../diff/tree/compare.ts';
import { DEFAULT_STRUCTURE_SETTINGS } from '../../diff/tree/compare.ts';
import { serializeToString } from '../../diff/tree/export.ts';
import { immediateContext } from '../../model/task.ts';
import { DEFAULT_TREE_DIFF_OPTIONS, type TreeDiffOptions } from '../../normalize/tree.ts';
import { ReformatError } from '../../reformat/output.ts';
import { parseXmlElements, parseXmlPair, type XmlNamespaces } from './parse.ts';

/** Both documents as compact JSON, after the convention. */
function converted(a: string, b = a, namespaces: XmlNamespaces = 'keep'): [string, string] {
  const [rootA, rootB] = parseXmlPair(a, b, namespaces);
  return [serializeToString(rootA), serializeToString(rootB)];
}

async function changes(a: string, b: string, options: Partial<TreeDiffOptions> = {}) {
  const [rootA, rootB] = parseXmlPair(a, b);
  const diff = await diffTrees(rootA, rootB, { ...DEFAULT_TREE_DIFF_OPTIONS, ...options }, immediateContext());
  const view = new TreeView(diff, rootA, rootB, 'xml');
  return view.changes(0, 100, 'all').map((entry) => `${entry.kind} ${entry.display} ${entry.a ?? ''} ${entry.b ?? ''}`);
}

describe('XML tree convention', () => {
  it('maps attributes, text and child elements', () => {
    const [tree] = converted(
      '<?xml version="1.0"?><!-- a comment --><book id="7" lang=\'en\'><title>Dune</title><price cur="EUR">9.50</price><note/></book>',
    );
    expect(tree).toBe(
      '{"book":{"@id":"7","@lang":"en","title":"Dune","price":{"@cur":"EUR","#text":"9.50"},"note":""}}',
    );
  });

  it('makes arrays of repeated elements - on both sides if either repeats', () => {
    const [a, b] = converted('<list><item>a</item><other/></list>', '<list><item>a</item><item>b</item></list>');
    expect(a).toBe('{"list":{"item":["a"],"other":""}}');
    expect(b).toBe('{"list":{"item":["a","b"]}}');
  });

  it('decodes references and CDATA, trims text and keeps it under xml:space="preserve"', () => {
    const [tree] = converted(
      '<r><a>  x &amp; y &#65;&#x42; &unknown;  </a><b><![CDATA[<raw>]]></b><c xml:space="preserve">  kept  </c>' +
        '<p>Hello <em>you</em> there</p><d attr="a&#10;b\tc"/></r>',
    );
    expect(JSON.parse(tree)).toEqual({
      r: {
        a: 'x & y AB &unknown;',
        b: '<raw>',
        c: { '@xml:space': 'preserve', '#text': '  kept  ' },
        p: { '#text': 'Hello there', em: 'you' },
        d: { '@attr': 'a\nb c' },
      },
    });
  });

  it('keeps or strips namespace prefixes', () => {
    const xml = '<x:doc xmlns:x="urn:x" xmlns="urn:d"><x:a x:k="1">t</x:a></x:doc>';
    expect(converted(xml)[0]).toBe('{"x:doc":{"@xmlns:x":"urn:x","@xmlns":"urn:d","x:a":{"@x:k":"1","#text":"t"}}}');
    expect(converted(xml, xml, 'strip')[0]).toBe('{"doc":{"a":{"@k":"1","#text":"t"}}}');
  });

  it('never expands entities from a DTD (billion laughs)', () => {
    const laughs =
      '<!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;">]>' +
      '<lolz>&lol2;</lolz>';
    expect(converted(laughs)[0]).toBe('{"lolz":"&lol2;"}');
  });

  it('handles many siblings and deep nesting', () => {
    const [many] = parseXmlPair(`<r>${'<i/>'.repeat(200_000)}</r>`, '<r/>');
    const list = many.type === 'object' ? many.values[0] : undefined;
    expect(list?.type === 'object' && list.values[0]?.type === 'array' && list.values[0].items.length).toBe(200_000);
    const depth = 50_000;
    expect(() => parseXmlPair(`${'<d>'.repeat(depth)}x${'</d>'.repeat(depth)}`, '<d/>')).not.toThrow();
  });

  it('reports syntax errors with their position', () => {
    expect(() => parseXmlPair('<a><b></a>', '<a/>')).toThrow(
      new ReformatError('end tag </a> does not match <b> from line 1', 1, 7),
    );
    expect(() => parseXmlPair('<a/>text', '<a/>')).toThrow(/text outside the root element/);
  });

  it('normalizes line breaks in text, CDATA and attribute values (XML 1.0, 2.11)', () => {
    const lf = '<r><a>l1\nl2</a><b c="x\ny"/><p xml:space="preserve">a\nb</p><d><![CDATA[c\nd]]></d><e>a&#13;b</e></r>';
    const [crlf, cr] = converted(lf.replaceAll('\n', '\r\n'), lf.replaceAll('\n', '\r'));
    const [expected] = converted(lf);
    expect(crlf).toBe(expected);
    expect(cr).toBe(expected);
    // a line break in an attribute is one space; a \r written as a reference stays
    expect(JSON.parse(expected)).toMatchObject({ r: { b: { '@c': 'x y' }, e: 'a\rb' } });
  });

  it('keeps colliding attribute names when stripping namespaces, independent of their order', () => {
    const [a, b] = converted(
      '<r xmlns:a="urn:a" xmlns:b="urn:b" a:id="1" b:id="2" c:x="3" id="4"/>',
      '<r xmlns:b="urn:b" xmlns:a="urn:a" id="4" b:id="2" a:id="1" c:x="3"/>',
      'strip',
    );
    expect(JSON.parse(a)).toEqual({ r: { '@a:id': '1', '@b:id': '2', '@x': '3', '@id': '4' } });
    expect(JSON.parse(b)).toEqual(JSON.parse(a));
  });

  it('matches end tags as written, also when namespaces are stripped', () => {
    const xml = '<a:x xmlns:a="u" xmlns:b="v"></b:x>';
    expect(() => parseXmlPair(xml, '<x/>')).toThrow(/end tag <\/b:x> does not match <a:x>/);
    expect(() => parseXmlPair(xml, '<x/>', 'strip')).toThrow(/end tag <\/b:x> does not match <a:x>/);
    expect(() => parseXmlPair('<a:x xmlns:a="u"><a:y>t</a:y></a:x>', '<x/>', 'strip')).not.toThrow();
  });

  it('keeps no whitespace between child elements, with the same text for mixed content', () => {
    const mixed = '<p>  Hello  <em>you</em>\n   <b/>  there  </p>';
    const [r] = parseXmlElements(`<r>\n  <a>x</a>\n  ${mixed}\n  <s xml:space="preserve"> <i/> </s>\n</r>`).children;
    expect(r?.texts).toEqual([]);
    expect(r?.children[1]?.texts).toEqual(['Hello', 'there']);
    expect(r?.children[2]?.texts).toEqual([' ', ' ']);
    expect(JSON.parse(converted(mixed)[0])).toEqual({ p: { '#text': 'Hello there', em: 'you', b: '' } });
  });
});

describe('XML structural diff', () => {
  const catalog = (books: string[], indent = '') =>
    `<catalog>\n${books.map((book) => `${indent}${book}`).join('\n')}\n</catalog>`;
  const books = [
    '<book id="b1" price="10.00"><title>One</title></book>',
    '<book id="b2" price="12.00"><title>Two</title></book>',
    '<book id="b3" price="15.00"><title>Three</title></book>',
  ];

  it('reports exactly the changed attribute of a re-ordered, re-indented document', async () => {
    const changedBooks = [books[2], books[0]?.replace('10.00', '11.00'), books[1]] as string[];
    const a = catalog(books);
    const b = catalog(changedBooks, '    ');
    expect(await changes(a, b, { ignoreOrder: true })).toEqual(['changed /catalog/book[2]/@price "10.00" "11.00"']);
    // matched by key, order counting: the moves are reported too
    expect(await changes(a, b, { arrays: [{ path: '/catalog/book', mode: 'key', key: '@id' }] })).toContain(
      'changed /catalog/book[2]/@price "10.00" "11.00"',
    );
  });

  it('shows paths like XPath and text as text()', async () => {
    expect(await changes('<r><p lang="en">Hi</p></r>', '<r><p lang="en">Hello</p><q/></r>')).toEqual([
      'changed /r/p/text() "Hi" "Hello"',
      'added /r/q  ""',
    ]);
  });

  it('compares XML files end to end, with namespaces stripped if asked', async () => {
    const a = new Blob(['<a:doc xmlns:a="urn:1"><a:v>1</a:v></a:doc>']);
    const b = new Blob(['<b:doc xmlns:b="urn:1"><b:v>1</b:v></b:doc>']);
    const formats = { a: 'xml', b: 'xml' } as const;
    const kept = await compareTreeFiles(a, b, formats, DEFAULT_STRUCTURE_SETTINGS, immediateContext());
    expect(kept?.summary.changes).toBe(2);
    const stripped = await compareTreeFiles(
      a,
      b,
      formats,
      { ...DEFAULT_STRUCTURE_SETTINGS, xmlNamespaces: 'strip' },
      immediateContext(),
    );
    expect(stripped?.summary).toMatchObject({ changes: 0, style: 'xml', a: { format: 'xml' } });
  });
});
