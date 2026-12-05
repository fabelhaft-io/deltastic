import { LineWriter, ReformatError, type Indent, type SinkResult, type TextSink } from './output.ts';

/**
 * XML reformatting (CLAUDE.md, "Reformat"): a streaming tokenizer - chunk by chunk, no DOM - feeds a printer that
 * puts one element per line. Text-only elements stay on one line (`<name>Anna</name>`), whitespace between elements
 * is dropped. Mixed content (text and elements side by side, as in `<p>Hello <b>you</b></p>`) and elements with
 * `xml:space="preserve"` are written as they are, from that point to the element's end, since re-indenting them
 * would change their text.
 *
 * Canonical output also sorts attributes (namespace declarations first), uses `"` quotes, decodes character
 * references and escapes minimally (unknown entities stay), turns CDATA into text and `<a></a>` into `<a/>`.
 * Checks well-formedness as far as the layout needs it: tags, quotes, end tags matching start tags, nothing left
 * open. It does not validate names in depth, entities or namespaces.
 */

export interface XmlOptions {
  mode: 'pretty' | 'canonical';
  indent: Indent;
  /** one attribute per line for elements with more than one */
  attributesPerLine: boolean;
}

type TokenKind = 'text' | 'tag' | 'comment' | 'cdata' | 'pi' | 'declaration';

const TERMINATORS: Partial<Record<TokenKind, string>> = { comment: '-->', cdata: ']]>', pi: '?>' };
const PREFIXES: Partial<Record<TokenKind, number>> = { comment: 4, cdata: 9, pi: 2, declaration: 2, tag: 1 };

const WHITESPACE = /^[ \t\r\n]*$/;
const NAME = /^[^\s<>/="'!?][^\s<>/="']*$/;
const START_NAME = /^<([^\s/>]+)/y;
const ATTRIBUTE = /[ \t\r\n]+([^\s=/>"']+)[ \t\r\n]*=[ \t\r\n]*(?:"([^"]*)"|'([^']*)')/y;
const TAG_END = /[ \t\r\n]*(\/?)>$/y;
const END_TAG = /^<\/([^\s>]+)[ \t\r\n]*>$/;

export interface Attribute {
  name: string;
  /** as written: references not decoded */
  value: string;
  quote: '"' | "'";
}

export interface StartTag {
  name: string;
  attributes: Attribute[];
  selfClosing: boolean;
}

/** A problem a handler finds in a token; the reader reports it with the token's line and column. */
export class XmlProblem extends Error {}

/**
 * Receives the tokens of `XmlReader`: the printer (Reformat) or the tree builder (structural diff). Text is passed
 * as written (references not decoded, CDATA with its `<![CDATA[` `]]>`).
 */
export interface XmlHandler {
  start(tag: StartTag, line: number): void;
  /** closes the current element; returns a problem if the end tag doesn't match */
  end(name: string): string | null;
  text(source: string, cdata: boolean): void;
  /** comments, processing instructions, declarations */
  other(text: string): void;
  /** the innermost element that is still open */
  openElement(): { name: string; line: number } | undefined;
  result(): SinkResult;
}

interface Frame {
  name: string;
  /** line of the start tag in the input, for "not closed" errors */
  line: number;
  hasChild: boolean;
  hasText: boolean;
}

class XmlReader implements TextSink {
  private readonly printer: XmlHandler;
  /** unscanned input; a pending token always starts at index 0 */
  private buffer = '';
  /** scanned pieces of the pending token from earlier chunks */
  private parts: string[] = [];
  private pending: TokenKind | null = null;
  /** where to continue looking for the end of the pending token */
  private scan = 0;
  /** inside a tag or declaration: the open quote (0 = none) */
  private quote = 0;
  /** inside a declaration: depth of `[ ... ]` (DOCTYPE internal subset) */
  private brackets = 0;
  /** input position (1-based) of the next unconsumed character */
  private line = 1;
  private column = 1;

  constructor(handler: XmlHandler) {
    this.printer = handler;
  }

  push(chunk: string): void {
    this.buffer = this.buffer.length > 0 ? this.buffer + chunk : chunk;
    this.drain(false);
  }

  end(): SinkResult {
    this.drain(true);
    if (this.pending !== null || this.buffer.length > 0) {
      const kind = this.pending ?? 'tag';
      throw this.error(`unterminated ${kind === 'tag' ? 'tag' : kind === 'pi' ? 'processing instruction' : kind}`);
    }
    const open = this.printer.openElement();
    if (open) {
      throw this.error(`element <${open.name}> from line ${open.line} is not closed`);
    }
    return this.printer.result();
  }

  private drain(final: boolean): void {
    const buffer = this.buffer;
    const n = buffer.length;
    let pos = 0;
    while (pos < n || (final && this.pending !== null)) {
      if (this.pending === null) {
        const kind = classify(buffer, pos, final);
        if (kind === null) {
          break;
        }
        this.pending = kind;
        this.scan = pos + (PREFIXES[kind] ?? 0);
        this.quote = 0;
        this.brackets = 0;
      }
      const kind = this.pending;
      const end = this.findEnd(kind, buffer, pos, final);
      if (end < 0) {
        // incomplete: keep what was scanned as parts, and only an unscanned tail in the buffer
        // (never cut into the opening `<!--`, or `<!-->` would end a comment)
        const terminator = TERMINATORS[kind];
        const keep = terminator ? Math.max(pos, this.scan, n - (terminator.length - 1)) : n;
        if (keep > pos) {
          this.parts.push(buffer.slice(pos, keep));
        }
        this.buffer = buffer.slice(keep);
        this.scan = TERMINATORS[kind] || kind === 'text' ? 0 : this.buffer.length;
        return;
      }
      const piece = buffer.slice(pos, end);
      const text = this.parts.length > 0 ? this.parts.join('') + piece : piece;
      this.parts = [];
      this.pending = null;
      this.token(kind, text);
      pos = end;
    }
    this.buffer = pos > 0 ? buffer.slice(pos) : buffer;
  }

  /** The index after the pending token's end in `buffer`, or -1 if it isn't complete yet. */
  private findEnd(kind: TokenKind, buffer: string, pos: number, final: boolean): number {
    const n = buffer.length;
    const terminator = TERMINATORS[kind];
    if (terminator) {
      const at = buffer.indexOf(terminator, Math.max(pos, this.scan));
      return at < 0 ? -1 : at + terminator.length;
    }
    if (kind === 'text') {
      const at = buffer.indexOf('<', Math.max(pos, this.scan));
      return at >= 0 ? at : final ? n : -1;
    }
    for (let i = Math.max(pos, this.scan); i < n; i++) {
      const c = buffer.charCodeAt(i);
      if (this.quote !== 0) {
        if (c === this.quote) {
          this.quote = 0;
        }
      } else if (c === 34 || c === 39) {
        this.quote = c;
      } else if (kind === 'declaration' && c === 91) {
        this.brackets++;
      } else if (kind === 'declaration' && c === 93) {
        this.brackets--;
      } else if (c === 62 && this.brackets <= 0) {
        return i + 1;
      } else if (c === 60 && kind === 'tag') {
        // `<a <b>`: the tag before was not closed
        const text = this.parts.join('') + buffer.slice(pos, i);
        throw this.errorIn(text, text.length, `unexpected "<" in a tag (missing ">"?)`);
      }
    }
    return -1;
  }

  private token(kind: TokenKind, text: string): void {
    try {
      this.dispatch(kind, text);
    } catch (error) {
      throw error instanceof XmlProblem ? this.errorIn(text, 0, error.message) : error;
    }
    this.advance(text);
  }

  private dispatch(kind: TokenKind, text: string): void {
    switch (kind) {
      case 'text':
        this.printer.text(text, false);
        break;
      case 'cdata':
        this.printer.text(text, true);
        break;
      case 'tag':
        if (text.charCodeAt(1) === 47) {
          const match = END_TAG.exec(text);
          if (!match) {
            throw this.errorIn(text, 0, `malformed end tag ${JSON.stringify(text)}`);
          }
          const problem = this.printer.end(match[1] as string);
          if (problem) {
            throw this.errorIn(text, 0, problem);
          }
        } else {
          this.printer.start(this.parseStart(text), this.line);
        }
        break;
      default:
        this.printer.other(text);
    }
  }

  private parseStart(text: string): StartTag {
    START_NAME.lastIndex = 0;
    const name = START_NAME.exec(text)?.[1];
    if (!name || !NAME.test(name)) {
      throw this.errorIn(text, 1, `invalid tag ${JSON.stringify(text.length > 40 ? `${text.slice(0, 40)}…` : text)}`);
    }
    const attributes: Attribute[] = [];
    let at = 1 + name.length;
    for (;;) {
      ATTRIBUTE.lastIndex = at;
      const match = ATTRIBUTE.exec(text);
      if (!match) {
        break;
      }
      const double = match[2] !== undefined;
      attributes.push({
        name: match[1] as string,
        value: (double ? match[2] : match[3]) as string,
        quote: double ? '"' : "'",
      });
      at = ATTRIBUTE.lastIndex;
    }
    TAG_END.lastIndex = at;
    const end = TAG_END.exec(text);
    if (!end) {
      const rest = text.slice(at).trim();
      const attribute = /^([^\s=/>]+)/.exec(rest)?.[1];
      const problem =
        attribute && !rest.slice(attribute.length).trimStart().startsWith('=')
          ? `attribute "${attribute}" has no value`
          : `malformed attribute in <${name}>`;
      throw this.errorIn(text, at + (text.slice(at).length - text.slice(at).trimStart().length), problem);
    }
    return { name, attributes, selfClosing: end[1] === '/' };
  }

  private advance(text: string): void {
    const last = text.lastIndexOf('\n');
    if (last < 0) {
      this.column += text.length;
      return;
    }
    for (let at = text.indexOf('\n'); at >= 0; at = text.indexOf('\n', at + 1)) {
      this.line++;
    }
    this.column = text.length - last;
  }

  /** An error at `offset` within a token that starts at the current position. */
  private errorIn(text: string, offset: number, message: string): ReformatError {
    const before = text.slice(0, offset);
    const last = before.lastIndexOf('\n');
    if (last < 0) {
      return new ReformatError(message, this.line, this.column + offset);
    }
    let line = this.line;
    for (let at = before.indexOf('\n'); at >= 0; at = before.indexOf('\n', at + 1)) {
      line++;
    }
    return new ReformatError(message, line, offset - last);
  }

  /** An error at the start of the pending token (or the end of the input). */
  private error(message: string): ReformatError {
    return new ReformatError(message, this.line, this.column);
  }
}

/** The kind of the token starting at `pos`, or null if more input is needed to tell. */
function classify(buffer: string, pos: number, final: boolean): TokenKind | null {
  if (buffer.charCodeAt(pos) !== 60) {
    return 'text';
  }
  const head = buffer.slice(pos, pos + 9);
  if (head.startsWith('<!--')) {
    return 'comment';
  }
  if (head.startsWith('<![CDATA[')) {
    return 'cdata';
  }
  if (!final && head.length < 9 && ('<!--'.startsWith(head) || '<![CDATA['.startsWith(head))) {
    return null;
  }
  if (head.startsWith('<!')) {
    return 'declaration';
  }
  if (head.startsWith('<?')) {
    return 'pi';
  }
  return head.length < 2 && !final ? null : 'tag';
}

class XmlPrinter implements XmlHandler {
  private readonly writer: LineWriter;
  private readonly canonical: boolean;
  private readonly attributesPerLine: boolean;
  private readonly stack: Frame[] = [];
  /** index in `stack` of the element whose content is written as is, or -1 */
  private rawFrom = -1;
  /** trailing whitespace of inline text: dropped before the end tag, kept if mixed content follows */
  private trailing = '';

  constructor(options: XmlOptions) {
    this.writer = new LineWriter(options.indent);
    this.canonical = options.mode === 'canonical';
    this.attributesPerLine = options.attributesPerLine;
  }

  private get raw(): boolean {
    return this.rawFrom >= 0;
  }

  private get top(): Frame | undefined {
    return this.stack[this.stack.length - 1];
  }

  start(tag: StartTag, line: number): void {
    const parent = this.top;
    const depth = this.stack.length;
    if (!this.raw && parent?.hasText) {
      // text, then an element: mixed content
      this.startRaw(depth - 1);
    }
    if (this.raw) {
      this.writer.write(this.renderStart(tag), depth);
    } else {
      this.writer.newline();
      this.writeStart(tag, depth);
      if (parent) {
        parent.hasChild = true;
      }
    }
    if (tag.selfClosing) {
      if (!this.raw) {
        this.writer.newline();
      }
      return;
    }
    this.stack.push({ name: tag.name, line, hasChild: false, hasText: false });
    if (!this.raw && tag.attributes.some((a) => a.name === 'xml:space' && a.value === 'preserve')) {
      this.rawFrom = depth;
    }
  }

  /** Closes the current element; returns a problem if the end tag doesn't match. */
  end(name: string): string | null {
    const frame = this.top;
    if (!frame) {
      return `end tag </${name}> without a start tag`;
    }
    if (frame.name !== name) {
      return `end tag </${name}> does not match <${frame.name}> from line ${frame.line}`;
    }
    this.stack.pop();
    this.trailing = '';
    const depth = this.stack.length;
    if (this.raw) {
      this.writer.write(`</${name}>`, depth);
      if (this.rawFrom === depth) {
        this.rawFrom = -1;
        this.writer.newline();
      }
      return null;
    }
    if (frame.hasChild) {
      this.writer.newline();
      this.writer.write(`</${name}>`, depth);
    } else if (!frame.hasText && this.canonical) {
      this.writer.replaceLast('/>');
    } else {
      this.writer.write(`</${name}>`, depth);
    }
    this.writer.newline();
    return null;
  }

  text(source: string, cdata: boolean): void {
    let value = source;
    if (this.canonical) {
      value = cdata ? escapeText(source.slice(9, -3), false) : escapeText(source, true);
    }
    const depth = this.stack.length;
    if (this.raw) {
      const shown = this.writer.lineOpen ? value : value.trimStart();
      if (shown !== '') {
        this.writer.write(shown, depth);
      }
      return;
    }
    if (WHITESPACE.test(value)) {
      return;
    }
    const frame = this.top;
    if (!frame) {
      this.writer.newline();
      this.writer.write(value.trim(), 0);
      this.writer.newline();
      return;
    }
    if (frame.hasChild) {
      // an element, then text: mixed content
      this.rawFrom = depth - 1;
      this.writer.newline();
      this.writer.write(value.trimStart(), depth);
      return;
    }
    // text after the start tag, on its line; a following end tag joins it
    const body = frame.hasText ? this.trailing + value : value.trimStart();
    const shown = body.trimEnd();
    this.trailing = body.slice(shown.length);
    this.writer.write(shown, depth);
    frame.hasText = true;
  }

  /** Comments, processing instructions, declarations: a line of their own. */
  other(text: string): void {
    const frame = this.top;
    const depth = this.stack.length;
    if (!this.raw && frame?.hasText) {
      this.startRaw(depth - 1);
    }
    if (this.raw) {
      this.writer.write(text, depth);
      return;
    }
    this.writer.newline();
    this.writer.write(text, depth);
    this.writer.newline();
    if (frame) {
      frame.hasChild = true;
    }
  }

  /** From here to the end of the element at `index`, the content is written as it is. */
  private startRaw(index: number): void {
    this.rawFrom = index;
    if (this.trailing !== '') {
      this.writer.write(this.trailing, index + 1);
      this.trailing = '';
    }
  }

  /** The innermost element that is still open. */
  openElement(): Frame | undefined {
    return this.top;
  }

  result(): SinkResult {
    return this.writer.result();
  }

  private attributes(tag: StartTag): string[] {
    if (!this.canonical) {
      return tag.attributes.map((a) => `${a.name}=${a.quote}${a.value}${a.quote}`);
    }
    return tag.attributes
      .map((a, index) => ({ a, index }))
      .sort((x, y) => compareAttributes(x.a.name, y.a.name) || x.index - y.index)
      .map(({ a }) => `${a.name}="${escapeAttribute(a.value)}"`);
  }

  private renderStart(tag: StartTag): string {
    const attributes = this.attributes(tag);
    return `<${tag.name}${attributes.map((a) => ` ${a}`).join('')}${tag.selfClosing ? '/>' : '>'}`;
  }

  /** Writes a start tag; its closing `>` is a piece of its own, so `replaceLast` can turn it into `/>`. */
  private writeStart(tag: StartTag, depth: number): void {
    const attributes = this.attributes(tag);
    const close = tag.selfClosing ? '/>' : '>';
    if (this.attributesPerLine && attributes.length > 1) {
      this.writer.write(`<${tag.name}`, depth);
      for (const attribute of attributes) {
        this.writer.newline();
        this.writer.write(attribute, depth + 1);
      }
    } else {
      this.writer.write(`<${tag.name}${attributes.map((a) => ` ${a}`).join('')}`, depth);
    }
    this.writer.write(close, depth);
  }
}

/** Namespace declarations first, then by name (UTF-16 code units). */
function compareAttributes(a: string, b: string): number {
  const nsA = a === 'xmlns' || a.startsWith('xmlns:');
  const nsB = b === 'xmlns' || b.startsWith('xmlns:');
  if (nsA !== nsB) {
    return nsA ? -1 : 1;
  }
  return a < b ? -1 : a > b ? 1 : 0;
}

const ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
const REFERENCE = /&(?:#(\d+)|#[xX]([0-9a-fA-F]+)|([A-Za-z_][\w.-]*));/g;

/** Decodes character references and the predefined entities; unknown entities stay as written. */
export function decodeReferences(text: string): string {
  return text.includes('&') ? decode(text, (char) => char) : text;
}

function decode(text: string, escape: (char: string) => string): string {
  let out = '';
  let last = 0;
  REFERENCE.lastIndex = 0;
  for (let match = REFERENCE.exec(text); match; match = REFERENCE.exec(text)) {
    out += escapeAll(text.slice(last, match.index), escape);
    const [whole, decimal, hex, name] = match;
    if (name !== undefined) {
      const known = ENTITIES[name];
      out += known === undefined ? whole : escape(known);
    } else {
      const code = decimal !== undefined ? Number(decimal) : parseInt(hex as string, 16);
      out += code > 0x10ffff || code === 0 ? whole : escape(String.fromCodePoint(code));
    }
    last = match.index + whole.length;
  }
  return out + escapeAll(text.slice(last), escape);
}

function escapeAll(text: string, escape: (char: string) => string): string {
  return text.replace(/[&<>"\r\n\t]/g, escape);
}

const TEXT_ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '\r': '&#xD;' };
const ATTRIBUTE_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '"': '&quot;',
  '\t': '&#x9;',
  '\n': '&#xA;',
  '\r': '&#xD;',
};

/**
 * Canonical text: line breaks normalized to `\n` (XML 1.0, 2.11: CRLF and LF files give the same lines), references
 * decoded, then only `&`, `<`, `>` and CR (from a reference) escaped. `references`: false for CDATA.
 */
function escapeText(text: string, references: boolean): string {
  const escape = (char: string) => TEXT_ESCAPES[char] ?? char;
  const normalized = text.includes('\r') ? text.replace(/\r\n?/g, '\n') : text;
  return references ? decode(normalized, escape) : escapeAll(normalized, escape);
}

/**
 * Canonical attribute value: a line break (`\r\n` is one) and other literal whitespace normalized to a space (as an
 * XML parser does), then escaped.
 */
function escapeAttribute(value: string): string {
  return decode(value.replace(/\r\n|[\t\n\r]/g, ' '), (char) => ATTRIBUTE_ESCAPES[char] ?? char);
}

export function createXmlFormatter(options: XmlOptions): TextSink {
  return new XmlReader(new XmlPrinter(options));
}

/** The tokenizer with another handler (the tree builder of the structural diff). */
export function createXmlTokenReader(handler: XmlHandler): TextSink {
  return new XmlReader(handler);
}
