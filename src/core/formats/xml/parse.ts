import { JsonArray, JsonObject, JsonScalar, escapeSegment, type JsonNode } from '../../model/tree.ts';
import type { TreeBudget } from '../../model/budget.ts';
import type { TaskContext } from '../../model/task.ts';
import {
  createXmlTokenReader,
  decodeReferences,
  XmlProblem,
  type StartTag,
  type XmlHandler,
} from '../../reformat/xml.ts';
import { flatCopy, StringPool } from '../pool.ts';
import type { SinkResult } from '../text/lines.ts';
import { readText, type TextEncoding } from '../text/read.ts';

/**
 * XML -> Tree (CLAUDE.md, "Structural diff"), so XML is compared with the same diff, views and exports as JSON:
 *
 * - the document is an object with the top-level element(s) as members: `<catalog>` -> `{"catalog": ...}`
 * - an element with neither attributes nor child elements is its text, a string (`<price>9.50</price>` ->
 *   `"9.50"`, `<a/>` -> `""`); otherwise an object with `@name` per attribute, `#text` for its text (if any) and a
 *   member per child element name
 * - same-named siblings are an array - and so is every element at a path where the name repeats anywhere, in A or
 *   in B, so one `<item>` against two is not a type change. The order of differently named siblings is not kept
 * - text is trimmed (mixed content: its pieces trimmed and joined with a space), except under
 *   `xml:space="preserve"`; references and the predefined entities are decoded, unknown entities stay as written;
 *   CDATA is text; comments and processing instructions are dropped
 * - line breaks are normalized first (XML 1.0, 2.11): `\r\n` and a lone `\r` in text, CDATA and attribute values
 *   are `\n` (in attribute values then a space, like all literal whitespace), so CRLF and LF files are equal
 * - no DTD processing: entities are never expanded (no billion laughs)
 * - namespaces: prefixes kept as written, or stripped with `xmlns` declarations (`namespaces: 'strip'`). Attributes
 *   whose local names collide when stripped (`a:id`, `b:id`) all keep their names as written, so none is lost and
 *   the result doesn't depend on their order. End tags must match their start tags as written in both modes
 */

export type XmlNamespaces = 'keep' | 'strip';

export interface XmlDocument {
  root: JsonNode | null;
  nodes: number;
  sizeBytes: number;
  encoding: TextEncoding;
}

/**
 * An element as parsed, before the conversion (which needs both documents). Holds no views into the input (names
 * shared, long texts and values copied), and once an element has child elements, only the trimmed pieces of its
 * text that aren't empty (all `textOf` needs) - not the whitespace between the children of every element.
 */
export class XmlElement {
  readonly name: string;
  readonly attributes: Array<[string, string]>;
  readonly children: XmlElement[] = [];
  readonly texts: string[] = [];
  readonly preserve: boolean;

  constructor(name: string, attributes: Array<[string, string]>, preserve: boolean) {
    this.name = name;
    this.attributes = attributes;
    this.preserve = preserve;
  }
}

class XmlTreeBuilder implements XmlHandler {
  /** the document: its top-level elements */
  readonly document = new XmlElement('', [], false);
  /** open elements, with their names as written (end tags must match them) */
  private readonly stack: Array<{ element: XmlElement; name: string; line: number }> = [];
  private readonly namespaces: XmlNamespaces;
  private readonly budget: TreeBudget | null;
  /** names once, and no views into the input (see `StringPool`) */
  private readonly pool = new StringPool();

  constructor(namespaces: XmlNamespaces, budget: TreeBudget | null) {
    this.namespaces = namespaces;
    this.budget = budget;
  }

  start(tag: StartTag, line: number): void {
    // the values it becomes: the element and its attributes (about the count `convert` arrives at)
    this.budget?.takeValues(1 + tag.attributes.length);
    const parent = this.stack[this.stack.length - 1]?.element ?? this.document;
    const attributes: Array<[string, string]> = [];
    let preserve = parent.preserve;
    for (const attribute of tag.attributes) {
      // an XML parser turns a line break (\r\n is one) and other literal whitespace in attribute values into a space
      const value = decodeReferences(attribute.value.replace(/\r\n|[\t\n\r]/g, ' '));
      if (attribute.name === 'xml:space') {
        preserve = value === 'preserve';
      }
      if (this.namespaces === 'strip' && (attribute.name === 'xmlns' || attribute.name.startsWith('xmlns:'))) {
        continue;
      }
      attributes.push([attribute.name, this.pool.value(value, false)]);
    }
    if (this.namespaces === 'strip') {
      this.stripAttributes(attributes);
    }
    for (const attribute of attributes) {
      attribute[0] = this.pool.key(attribute[0]);
    }
    const element = new XmlElement(this.pool.key(this.localName(tag.name)), attributes, preserve);
    if (parent.children.length === 0 && !parent.preserve) {
      // the first child: from now on only the text pieces that aren't whitespace count (see `textOf`)
      const texts = parent.texts.map((text) => text.trim()).filter((text) => text !== '');
      parent.texts.length = 0;
      for (const text of texts) {
        parent.texts.push(text);
      }
    }
    parent.children.push(element);
    if (!tag.selfClosing) {
      this.stack.push({ element, name: tag.name, line });
    }
  }

  /**
   * Strips the prefixes of attribute names - except where local names collide (`a:id` and `b:id`, or `id` and
   * `a:id`): those keep their names as written, so no value is lost and the result doesn't depend on their order.
   */
  private stripAttributes(attributes: Array<[string, string]>): void {
    const counts = new Map<string, number>();
    for (const attribute of attributes) {
      const local = this.localName(attribute[0]);
      counts.set(local, (counts.get(local) ?? 0) + 1);
    }
    for (const attribute of attributes) {
      const local = this.localName(attribute[0]);
      if (counts.get(local) === 1) {
        attribute[0] = local;
      }
    }
  }

  end(name: string): string | null {
    const frame = this.stack[this.stack.length - 1];
    if (!frame) {
      return `end tag </${name}> without a start tag`;
    }
    // as written, also when prefixes are stripped: <a:x></b:x> is no well-formed XML
    if (frame.name !== name) {
      return `end tag </${name}> does not match <${frame.name}> from line ${frame.line}`;
    }
    this.stack.pop();
    return null;
  }

  text(source: string, cdata: boolean): void {
    const element = this.stack[this.stack.length - 1]?.element;
    if (!element) {
      if (!/^[ \t\r\n]*$/.test(source)) {
        throw new XmlProblem(`text outside the root element: ${JSON.stringify(source.trim().slice(0, 40))}`);
      }
      return;
    }
    // line breaks normalized first (XML 1.0, 2.11): a \r of a character reference stays
    const raw = cdata ? source.slice(9, -3) : source;
    const normalized = raw.includes('\r') ? raw.replace(/\r\n?/g, '\n') : raw;
    let text = cdata ? normalized : decodeReferences(normalized);
    if (element.children.length > 0 && !element.preserve) {
      // between or after child elements: only what `textOf` keeps of it
      text = text.trim();
      if (text === '') {
        return;
      }
    }
    // a copy, not a view that keeps a whole chunk of the input alive (see `StringPool`)
    element.texts.push(text.length >= FLAT_MIN ? flatCopy(text) : text);
  }

  other(): void {}

  openElement(): { name: string; line: number } | undefined {
    const frame = this.stack[this.stack.length - 1];
    return frame ? { name: frame.name, line: frame.line } : undefined;
  }

  result(): SinkResult {
    return { lines: [], eols: new Uint8Array(0) };
  }

  private localName(name: string): string {
    if (this.namespaces === 'keep') {
      return name;
    }
    const colon = name.indexOf(':');
    return colon < 0 || name.startsWith('xml:') ? name : name.slice(colon + 1);
  }
}

/** V8 keeps substrings of at least this length as views into their parent string (see `StringPool`). */
const FLAT_MIN = 13;

/** The paths (element names joined, `/catalog/book`) at which an element name repeats under one parent. */
function repeatedPaths(document: XmlElement, into: Set<string>): void {
  const stack: Array<{ element: XmlElement; path: string }> = [{ element: document, path: '' }];
  // per element: its children's paths by name, one string per distinct name (not one per child)
  const paths = new Map<string, string>();
  while (stack.length > 0) {
    const { element, path } = stack.pop() as { element: XmlElement; path: string };
    paths.clear();
    for (const child of element.children) {
      let childPath = paths.get(child.name);
      if (childPath === undefined) {
        childPath = `${path}/${escapeSegment(child.name)}`;
        paths.set(child.name, childPath);
      } else {
        into.add(childPath);
      }
      if (child.children.length > 0) {
        stack.push({ element: child, path: childPath });
      }
    }
  }
}

/** An element's text: trimmed (pieces trimmed and joined for mixed content) unless whitespace is preserved. */
function textOf(element: XmlElement): string {
  if (element.preserve) {
    return element.texts.join('');
  }
  if (element.children.length === 0) {
    return element.texts.join('').trim();
  }
  return element.texts
    .map((text) => text.trim())
    .filter((text) => text !== '')
    .join(' ');
}

/** Converts a parsed document (iteratively); `repeated` from both documents. Returns the root and the node count. */
function convert(document: XmlElement, repeated: Set<string>): { root: JsonNode; nodes: number } {
  // names and short values once, and no views into the input (see `StringPool`)
  const pool = new StringPool();
  const string = (text: string) => new JsonScalar('string', pool.value(JSON.stringify(text), true));
  let nodes = 0;
  const root = new JsonObject();
  // per element: its node is created, then its children are attached when they are converted
  const stack: Array<{ element: XmlElement; path: string; into: JsonObject }> = [
    { element: document, path: '', into: root },
  ];
  nodes++;
  while (stack.length > 0) {
    const { element, path, into } = stack.pop() as { element: XmlElement; path: string; into: JsonObject };
    // children grouped by name, in order of first appearance
    const groups = new Map<string, XmlElement[]>();
    for (const child of element.children) {
      const group = groups.get(child.name);
      if (group) {
        group.push(child);
      } else {
        groups.set(child.name, [child]);
      }
    }
    for (const [name, children] of groups) {
      const childPath = `${path}/${escapeSegment(name)}`;
      const nodesOfGroup = children.map((child): JsonNode => {
        nodes++;
        const text = textOf(child);
        if (child.attributes.length === 0 && child.children.length === 0) {
          return string(text);
        }
        const object = new JsonObject();
        for (const [attribute, value] of child.attributes) {
          object.keys.push(pool.key(`@${attribute}`));
          object.values.push(string(value));
          nodes++;
        }
        if (text !== '') {
          object.keys.push('#text');
          object.values.push(string(text));
          nodes++;
        }
        stack.push({ element: child, path: childPath, into: object });
        return object;
      });
      into.keys.push(pool.key(name));
      if (repeated.has(childPath) || nodesOfGroup.length > 1) {
        const array = new JsonArray();
        // not push(...): a spread of 100,000s of siblings overflows the stack
        for (const node of nodesOfGroup) {
          array.items.push(node);
        }
        into.values.push(array);
        nodes++;
      } else {
        into.values.push(nodesOfGroup[0] as JsonNode);
      }
    }
  }
  return { root, nodes };
}

async function readXmlElements(
  blob: Blob,
  namespaces: XmlNamespaces,
  ctx: TaskContext,
  phase: string,
  budget: TreeBudget | null,
): Promise<{ document: XmlElement | null; encoding: TextEncoding } | null> {
  const remaining = budget?.remaining ?? 0;
  let builder = new XmlTreeBuilder(namespaces, budget);
  const result = await readText(blob, ctx, phase, undefined, () => {
    // a fresh builder per attempt: readText decodes again if UTF-8 fails
    if (budget) {
      budget.remaining = remaining;
    }
    builder = new XmlTreeBuilder(namespaces, budget);
    return createXmlTokenReader(builder);
  });
  return result.kind === 'binary' ? null : { document: builder.document, encoding: result.file.encoding };
}

/**
 * Parses two XML files into trees that follow the same convention (arrays where either side repeats a name).
 * Throws a `ReformatError` on a syntax error, tagged by the caller with its side, a `BudgetError` once both have
 * taken all of `budget` (one unit per element and attribute); null if a side is binary.
 */
export async function readXmlTrees(
  a: Blob,
  b: Blob,
  namespaces: XmlNamespaces,
  ctx: TaskContext,
  onError: (side: 'A' | 'B') => (error: unknown) => never,
  budget: TreeBudget | null = null,
): Promise<{ a: XmlDocument; b: XmlDocument } | null> {
  const parsedA = await readXmlElements(a, namespaces, ctx, 'parse A', budget).catch(onError('A'));
  const parsedB = parsedA ? await readXmlElements(b, namespaces, ctx, 'parse B', budget).catch(onError('B')) : null;
  if (!parsedA || !parsedB) {
    return null;
  }
  const repeated = new Set<string>();
  repeatedPaths(parsedA.document as XmlElement, repeated);
  repeatedPaths(parsedB.document as XmlElement, repeated);
  const side = (parsed: NonNullable<typeof parsedA>, blob: Blob): XmlDocument => {
    const document = parsed.document as XmlElement;
    // released as soon as it is converted: A's parsed elements are garbage while B is converted
    parsed.document = null;
    const empty = document.children.length === 0;
    const { root, nodes } = convert(document, repeated);
    return { root: empty ? null : root, nodes: empty ? 0 : nodes, sizeBytes: blob.size, encoding: parsed.encoding };
  };
  return { a: side(parsedA, a), b: side(parsedB, b) };
}

/** For tests: an XML string as parsed elements, before the conversion. */
export function parseXmlElements(text: string, namespaces: XmlNamespaces = 'keep'): XmlElement {
  const builder = new XmlTreeBuilder(namespaces, null);
  const reader = createXmlTokenReader(builder);
  reader.push(text);
  reader.end();
  return builder.document;
}

/** For tests: two XML strings as trees (synchronously, keep namespaces unless told otherwise). */
export function parseXmlPair(a: string, b: string, namespaces: XmlNamespaces = 'keep'): [JsonNode, JsonNode] {
  const documentA = parseXmlElements(a, namespaces);
  const documentB = parseXmlElements(b, namespaces);
  const repeated = new Set<string>();
  repeatedPaths(documentA, repeated);
  repeatedPaths(documentB, repeated);
  return [convert(documentA, repeated).root, convert(documentB, repeated).root];
}
