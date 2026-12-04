import { InputPosition, LineWriter, type Indent, type SinkResult, type TextSink } from './output.ts';

/**
 * JSON / JSON5 reformatting (CLAUDE.md, "Reformat"): a streaming lexer - one pass, chunk by chunk, no parse tree -
 * feeds a grammar check and then either the pretty-printer (tokens re-indented, written exactly as in the source:
 * numbers, escapes, duplicate keys and comments stay) or, for canonical output, a tree that is printed with sorted
 * keys and unified numbers and strings.
 *
 * The lexer accepts JSON5 (comments, single quotes, unquoted keys, trailing commas, hex numbers, Infinity / NaN),
 * which is a superset of JSON.
 */

export type TokenKind = '{' | '}' | '[' | ']' | ':' | ',' | 'string' | 'number' | 'ident' | 'comment' | 'line-comment';
export type Role = 'open' | 'close' | 'key' | 'value' | 'comma' | 'colon' | 'comment' | 'line-comment';

/** Receives the tokens with their grammatical role; the input is valid JSON5 so far when a token arrives. */
export interface TokenConsumer {
  token(role: Role, kind: TokenKind, text: string): void;
  finish(): void;
}

/** Lexer states (plain constants: `erasableSyntaxOnly` rules out enums). */
const State = {
  None: 0,
  String: 1,
  Number: 2,
  Ident: 3,
  Slash: 4,
  LineComment: 5,
  BlockComment: 6,
} as const;
type State = (typeof State)[keyof typeof State];

const NUMBER = /^[+-]?(?:Infinity|NaN|0[xX][0-9a-fA-F]+|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)$/;
const VALUE_IDENTS = new Set(['true', 'false', 'null', 'Infinity', 'NaN']);

const isSpace = (c: number) =>
  c === 32 ||
  c === 10 ||
  c === 13 ||
  c === 9 ||
  c === 0xa0 ||
  c === 0xfeff ||
  c === 0x2028 ||
  c === 0x2029 ||
  c === 11 ||
  c === 12;
const isDigit = (c: number) => c >= 48 && c <= 57;
const isLetter = (c: number) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
const isNumberChar = (c: number) => isDigit(c) || isLetter(c) || c === 46 || c === 43 || c === 45;
const isIdentStart = (c: number) => isLetter(c) || c === 95 || c === 36 || c > 127;
const isIdentChar = (c: number) => isIdentStart(c) || isDigit(c);

/** Tokenizes chunk by chunk; a token may span chunks. Checks the grammar and hands tokens with their role on. */
class JsonReader implements TextSink {
  private readonly position = new InputPosition();
  private readonly grammar = new JsonGrammar();
  private readonly consumer: TokenConsumer & { result(): SinkResult };
  private state: State = State.None;
  /** pieces of the current token from earlier chunks */
  private parts: string[] = [];
  private quote = 0;
  private escaped = false;
  /** the previous string character was an escaped `\r` (a `\r\n` line continuation) */
  private escapedCR = false;
  private star = false;

  constructor(consumer: TokenConsumer & { result(): SinkResult }) {
    this.consumer = consumer;
  }

  push(chunk: string): void {
    this.position.startChunk(chunk);
    const n = chunk.length;
    let start = 0;
    let i = 0;
    while (i < n) {
      switch (this.state) {
        case State.None: {
          const c = chunk.charCodeAt(i);
          if (isSpace(c)) {
            i++;
          } else if (c === 123 || c === 125 || c === 91 || c === 93 || c === 58 || c === 44) {
            this.emit(chunk[i] as TokenKind, chunk[i] as string, i);
            i++;
          } else if (c === 34 || c === 39) {
            this.state = State.String;
            this.quote = c;
            this.escaped = false;
            start = i++;
          } else if (isDigit(c) || c === 45 || c === 43 || c === 46) {
            this.state = State.Number;
            start = i++;
          } else if (isIdentStart(c)) {
            this.state = State.Ident;
            start = i++;
          } else if (c === 47) {
            this.state = State.Slash;
            start = i++;
          } else {
            throw this.position.error(`unexpected character ${JSON.stringify(chunk[i])}`, i);
          }
          break;
        }
        case State.String: {
          for (; i < n; i++) {
            const c = chunk.charCodeAt(i);
            if (this.escaped) {
              this.escaped = false;
              this.escapedCR = c === 13;
              continue;
            }
            if (c === 92) {
              this.escaped = true;
            } else if (c === this.quote) {
              i++;
              this.finishToken('string', chunk, start, i);
              break;
            } else if ((c === 10 && !this.escapedCR) || c === 13) {
              throw this.position.error('line break in a string (unterminated string?)', i);
            }
            this.escapedCR = false;
          }
          break;
        }
        case State.Number:
        case State.Ident: {
          const accept = this.state === State.Number ? isNumberChar : isIdentChar;
          while (i < n && accept(chunk.charCodeAt(i))) {
            i++;
          }
          if (i < n) {
            this.finishToken(this.state === State.Number ? 'number' : 'ident', chunk, start, i);
          }
          break;
        }
        case State.Slash: {
          const c = chunk.charCodeAt(i);
          if (c === 47) {
            this.state = State.LineComment;
          } else if (c === 42) {
            this.state = State.BlockComment;
            this.star = false;
          } else {
            throw this.position.error('unexpected character "/"', i - 1);
          }
          i++;
          break;
        }
        case State.LineComment: {
          let end = i;
          while (end < n && chunk.charCodeAt(end) !== 10 && chunk.charCodeAt(end) !== 13) {
            end++;
          }
          i = end;
          if (end < n) {
            this.finishToken('line-comment', chunk, start, end);
          }
          break;
        }
        case State.BlockComment: {
          for (; i < n; i++) {
            const c = chunk.charCodeAt(i);
            if (this.star && c === 47) {
              i++;
              this.finishToken('comment', chunk, start, i);
              break;
            }
            this.star = c === 42;
          }
          break;
        }
      }
    }
    if (this.state !== State.None) {
      this.parts.push(chunk.slice(start));
    }
    this.position.endChunk();
  }

  end(): SinkResult {
    this.position.startChunk('');
    switch (this.state) {
      case State.String:
        throw this.position.error('unterminated string');
      case State.BlockComment:
        throw this.position.error('unterminated comment');
      case State.Slash:
        throw this.position.error('unexpected character "/"');
      case State.Number:
        this.finishToken('number', '', 0, 0);
        break;
      case State.Ident:
        this.finishToken('ident', '', 0, 0);
        break;
      case State.LineComment:
        this.finishToken('line-comment', '', 0, 0);
        break;
      case State.None:
        break;
    }
    const problem = this.grammar.finish();
    if (problem) {
      throw this.position.error(problem);
    }
    this.consumer.finish();
    return this.consumer.result();
  }

  private finishToken(kind: TokenKind, chunk: string, start: number, end: number): void {
    const piece = chunk.slice(start, end);
    const continued = this.parts.length > 0;
    const text = continued ? this.parts.join('') + piece : piece;
    this.parts = [];
    this.state = State.None;
    // a token that began in an earlier chunk is reported at the start of this one
    this.emit(kind, text, continued ? 0 : start);
  }

  private emit(kind: TokenKind, text: string, index: number): void {
    if (kind === 'number' && !NUMBER.test(text)) {
      throw this.position.error(`invalid number ${JSON.stringify(text)}`, index);
    }
    const role = this.grammar.accept(kind, text);
    if (typeof role === 'object') {
      throw this.position.error(role.problem, index);
    }
    this.consumer.token(role, kind, text);
  }
}

type Expect = 'value' | 'value-or-close' | 'key' | 'key-or-close' | 'colon' | 'comma-or-close' | 'end';

/** The JSON5 grammar as a small state machine: what may come next. */
class JsonGrammar {
  /** true = object, false = array */
  private readonly stack: boolean[] = [];
  private expect: Expect = 'value';
  private started = false;

  accept(kind: TokenKind, text: string): Role | { problem: string } {
    if (kind === 'comment' || kind === 'line-comment') {
      return kind;
    }
    this.started = true;
    const inObject = this.stack[this.stack.length - 1] === true;
    const inArray = this.stack[this.stack.length - 1] === false;
    const expect = this.expect;
    switch (kind) {
      case '{':
      case '[':
        if (expect === 'value' || expect === 'value-or-close') {
          this.stack.push(kind === '{');
          this.expect = kind === '{' ? 'key-or-close' : 'value-or-close';
          return 'open';
        }
        break;
      case '}':
        if (inObject && (expect === 'key-or-close' || expect === 'comma-or-close' || expect === 'key')) {
          this.stack.pop();
          this.afterValue();
          return 'close';
        }
        break;
      case ']':
        if (inArray && (expect === 'value-or-close' || expect === 'comma-or-close' || expect === 'value')) {
          this.stack.pop();
          this.afterValue();
          return 'close';
        }
        break;
      case ',':
        if (expect === 'comma-or-close') {
          this.expect = inObject ? 'key' : 'value';
          return 'comma';
        }
        break;
      case ':':
        if (expect === 'colon') {
          this.expect = 'value';
          return 'colon';
        }
        break;
      default:
        if ((expect === 'key' || expect === 'key-or-close') && (kind === 'string' || kind === 'ident')) {
          this.expect = 'colon';
          return 'key';
        }
        if (expect === 'value' || expect === 'value-or-close') {
          if (kind === 'ident' && !VALUE_IDENTS.has(text)) {
            return { problem: `unexpected ${JSON.stringify(text)} - not a JSON value` };
          }
          this.afterValue();
          return 'value';
        }
    }
    const found =
      kind === 'string' ? 'a string' : kind === 'number' || kind === 'ident' ? JSON.stringify(text) : `"${kind}"`;
    return { problem: `expected ${this.describe(inObject)}, found ${found}` };
  }

  /** A problem with the end of the input, or null. */
  finish(): string | null {
    if (!this.started || this.expect === 'end') {
      return null;
    }
    return `unexpected end of the document, expected ${this.describe(this.stack[this.stack.length - 1] === true)}`;
  }

  private afterValue(): void {
    this.expect = this.stack.length > 0 ? 'comma-or-close' : 'end';
  }

  private describe(inObject: boolean): string {
    switch (this.expect) {
      case 'value':
        return 'a value';
      case 'value-or-close':
        return 'a value or "]"';
      case 'key':
        return 'a key';
      case 'key-or-close':
        return 'a key or "}"';
      case 'colon':
        return '":"';
      case 'comma-or-close':
        return `"," or "${inObject ? '}' : ']'}"`;
      case 'end':
        return 'the end of the document';
    }
  }
}

/** Re-indents tokens: one value per line, `{}` / `[]` for empty containers, comments kept in place. */
class JsonPrinter implements TokenConsumer {
  private readonly writer: LineWriter;
  private depth = 0;
  /** an opening bracket was written; the line breaks only if the container isn't empty */
  private pendingOpen = false;
  private spaceNext = false;

  constructor(indent: Indent) {
    this.writer = new LineWriter(indent);
  }

  token(role: Role, _kind: TokenKind, text: string): void {
    if (this.pendingOpen) {
      this.pendingOpen = false;
      if (role === 'close') {
        this.writer.write(text, this.depth);
        this.depth--;
        return;
      }
      this.writer.newline();
    }
    switch (role) {
      case 'open':
        this.put(text);
        this.depth++;
        this.pendingOpen = true;
        return;
      case 'close':
        this.writer.newline();
        this.depth--;
        this.put(text);
        return;
      case 'comma':
        this.writer.write(',', this.depth);
        this.writer.newline();
        this.spaceNext = false;
        return;
      case 'colon':
        this.writer.write(': ', this.depth);
        this.spaceNext = false;
        return;
      case 'comment':
        this.put(this.writer.lineOpen ? ` ${text}` : text);
        this.spaceNext = true;
        return;
      case 'line-comment':
        this.put(this.writer.lineOpen ? ` ${text}` : text);
        this.writer.newline();
        this.spaceNext = false;
        return;
      default:
        this.put(text);
    }
  }

  finish(): void {
    this.writer.newline();
  }

  result(): SinkResult {
    return this.writer.result();
  }

  private put(text: string): void {
    const spaced = this.spaceNext && this.writer.lineOpen ? ` ${text}` : text;
    this.spaceNext = false;
    this.writer.write(spaced, this.depth);
  }
}

type JsonNode =
  | { type: 'object'; keys: string[]; values: JsonNode[] }
  | { type: 'array'; items: JsonNode[] }
  | { type: 'scalar'; text: string };

/**
 * Canonical output: builds a tree (scalars already in canonical form), then prints it with keys sorted (by UTF-16
 * code units, stable - duplicate keys stay, in their order). Arrays are never sorted. Comments are dropped.
 */
class CanonicalJson implements TokenConsumer {
  private readonly indent: Indent;
  private readonly stack: Array<Extract<JsonNode, { type: 'object' | 'array' }>> = [];
  private root: JsonNode | null = null;
  private key = '';
  private comments = 0;
  private output: SinkResult | null = null;

  constructor(indent: Indent) {
    this.indent = indent;
  }

  token(role: Role, kind: TokenKind, text: string): void {
    switch (role) {
      case 'open': {
        const node: JsonNode = kind === '{' ? { type: 'object', keys: [], values: [] } : { type: 'array', items: [] };
        this.attach(node);
        this.stack.push(node);
        return;
      }
      case 'close':
        this.stack.pop();
        return;
      case 'key':
        this.key = kind === 'string' ? decodeString(text) : text;
        return;
      case 'value':
        this.attach({ type: 'scalar', text: canonicalScalar(kind, text) });
        return;
      case 'comment':
      case 'line-comment':
        this.comments++;
        return;
      default:
    }
  }

  finish(): void {
    const printer = new JsonPrinter(this.indent);
    if (this.root) {
      printTree(this.root, printer);
    }
    // the tree is as large as the document: free it as soon as it is printed
    this.root = null;
    printer.finish();
    this.output = printer.result();
  }

  result(): SinkResult {
    const output = this.output ?? { lines: [], eols: new Uint8Array(0) };
    return this.comments > 0
      ? { ...output, notes: [`${this.comments} ${this.comments === 1 ? 'comment' : 'comments'} dropped`] }
      : output;
  }

  private attach(node: JsonNode): void {
    const parent = this.stack[this.stack.length - 1];
    if (!parent) {
      this.root = node;
    } else if (parent.type === 'object') {
      parent.keys.push(this.key);
      parent.values.push(node);
    } else {
      parent.items.push(node);
    }
  }
}

/** Prints a tree without recursion (deeply nested input must not overflow the stack). */
function printTree(root: JsonNode, printer: JsonPrinter): void {
  interface Frame {
    node: Extract<JsonNode, { type: 'object' | 'array' }>;
    order: number[] | null;
    next: number;
  }
  const frames: Frame[] = [];
  const enter = (node: JsonNode) => {
    if (node.type === 'scalar') {
      printer.token('value', 'string', node.text);
      return;
    }
    printer.token('open', node.type === 'object' ? '{' : '[', node.type === 'object' ? '{' : '[');
    const order =
      node.type === 'object'
        ? node.keys.map((_, i) => i).sort((x, y) => compareKeys(node.keys[x] as string, node.keys[y] as string))
        : null;
    frames.push({ node, order, next: 0 });
  };
  enter(root);
  while (frames.length > 0) {
    const frame = frames[frames.length - 1] as Frame;
    const { node } = frame;
    const length = node.type === 'object' ? node.keys.length : node.items.length;
    if (frame.next >= length) {
      frames.pop();
      printer.token('close', node.type === 'object' ? '}' : ']', node.type === 'object' ? '}' : ']');
      continue;
    }
    if (frame.next > 0) {
      printer.token('comma', ',', ',');
    }
    const index = frame.order ? (frame.order[frame.next] as number) : frame.next;
    frame.next++;
    if (node.type === 'object') {
      printer.token('key', 'string', JSON.stringify(node.keys[index]));
      printer.token('colon', ':', ':');
      enter(node.values[index] as JsonNode);
    } else {
      enter(node.items[index] as JsonNode);
    }
  }
}

function compareKeys(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** A scalar token in canonical JSON form: strings decoded and re-encoded, numbers in one exact notation. */
export function canonicalScalar(kind: TokenKind, text: string): string {
  if (kind === 'string') {
    return JSON.stringify(decodeString(text));
  }
  if (kind === 'number') {
    return canonicalNumber(text);
  }
  return text;
}

const SIMPLE_ESCAPES: Record<string, string> = { b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v', '0': '\0' };

/** The value of a JSON / JSON5 string literal (with its quotes). */
export function decodeString(literal: string): string {
  const body = literal.slice(1, -1);
  if (!body.includes('\\')) {
    return body;
  }
  return body.replace(
    /\\(?:u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2})|(\r\n|[\s\S]))/g,
    (_, unicode: string | undefined, hex: string | undefined, other: string | undefined) => {
      if (unicode) {
        return String.fromCharCode(parseInt(unicode, 16));
      }
      if (hex) {
        return String.fromCharCode(parseInt(hex, 16));
      }
      const char = other as string;
      // line continuation (JSON5)
      if (char === '\n' || char === '\r\n' || char === '\r' || char === ' ' || char === ' ') {
        return '';
      }
      return SIMPLE_ESCAPES[char] ?? char;
    },
  );
}

/**
 * One notation per number value, exactly (no conversion to a double): `1.0`, `1`, `1e0` and `10e-1` all become
 * `1`; `-0` becomes `0`; hex becomes decimal. Plain decimals like JavaScript prints them, exponent notation
 * outside of 1e-6 .. 1e21.
 */
export function canonicalNumber(text: string): string {
  let sign = '';
  let rest = text;
  if (rest[0] === '+' || rest[0] === '-') {
    sign = rest[0] === '-' ? '-' : '';
    rest = rest.slice(1);
  }
  if (rest === 'Infinity') {
    return `${sign}Infinity`;
  }
  if (rest === 'NaN') {
    return 'NaN';
  }
  if (/^0[xX]/.test(rest)) {
    const value = BigInt(rest);
    return value === 0n ? '0' : `${sign}${value.toString()}`;
  }
  const match = /^(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(rest);
  if (!match) {
    return text;
  }
  const integer = match[1] ?? '';
  const all = integer + (match[2] ?? '');
  const lead = all.length - all.replace(/^0+/, '').length;
  const digits = all.slice(lead).replace(/0+$/, '');
  if (digits === '') {
    return '0';
  }
  // value = 0.<digits> x 10^point
  const point = integer.length - lead + Number(match[3] ?? 0);
  let plain: string;
  if (point > -6 && point <= 21) {
    if (point <= 0) {
      plain = `0.${'0'.repeat(-point)}${digits}`;
    } else if (point >= digits.length) {
      plain = digits + '0'.repeat(point - digits.length);
    } else {
      plain = `${digits.slice(0, point)}.${digits.slice(point)}`;
    }
  } else {
    const exponent = point - 1;
    plain = `${digits[0]}${digits.length > 1 ? `.${digits.slice(1)}` : ''}e${exponent >= 0 ? '+' : '-'}${Math.abs(exponent)}`;
  }
  return sign + plain;
}

/** A sink that checks and tokenizes JSON / JSON5 and hands the tokens to `consumer` (e.g. a tree builder). */
export function createJsonTokenReader(consumer: TokenConsumer & { result(): SinkResult }): TextSink {
  return new JsonReader(consumer);
}

export function createJsonFormatter(mode: 'pretty' | 'canonical', indent: Indent): TextSink {
  return new JsonReader(mode === 'pretty' ? new JsonPrinter(indent) : new CanonicalJson(indent));
}
