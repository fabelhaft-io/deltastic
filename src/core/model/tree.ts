/**
 * The Tree shape (CLAUDE.md, "Model"): JSON, JSON5 and (later) XML are parsed into it. Scalars keep their value
 * in canonical JSON form (`"text"`, `12.5`, `true`, `null`): numbers exactly as decimal strings, never as doubles,
 * so big integers and long decimals don't turn into false (or hidden) changes.
 *
 * `hash` is filled in by `TreeNormalizer.hash` under the comparison options (ignored paths, key case, ...): equal
 * hashes mean equal subtrees for the diff.
 */

export type ScalarKind = 'string' | 'number' | 'boolean' | 'null';

export class JsonScalar {
  readonly type = 'scalar';
  readonly kind: ScalarKind;
  /** canonical JSON literal */
  readonly value: string;
  hash = 0;

  constructor(kind: ScalarKind, value: string) {
    this.kind = kind;
    this.value = value;
  }
}

export class JsonObject {
  readonly type = 'object';
  /** in document order; duplicates are kept (the last one wins when compared) */
  readonly keys: string[] = [];
  readonly values: JsonNode[] = [];
  hash = 0;
}

export class JsonArray {
  readonly type = 'array';
  readonly items: JsonNode[] = [];
  hash = 0;
}

export type JsonNode = JsonScalar | JsonObject | JsonArray;

/**
 * A path as a linked list from the leaf up: cheap to extend while walking a tree (no array copies), turned into a
 * JSON Pointer only when a change is recorded.
 */
export interface PathRef {
  readonly segment: string;
  readonly parent: PathRef | null;
  readonly depth: number;
}

export function childPath(parent: PathRef | null, segment: string): PathRef {
  return { segment, parent, depth: (parent?.depth ?? 0) + 1 };
}

/** RFC 6901: `~` -> `~0`, `/` -> `~1`. */
export function escapeSegment(segment: string): string {
  return segment.includes('~') || segment.includes('/') ? segment.replace(/~/g, '~0').replace(/\//g, '~1') : segment;
}

export function unescapeSegment(segment: string): string {
  return segment.includes('~') ? segment.replace(/~1/g, '/').replace(/~0/g, '~') : segment;
}

/** The JSON Pointer of a path (`""` is the root). */
export function toPointer(path: PathRef | null): string {
  const segments: string[] = [];
  for (let at = path; at; at = at.parent) {
    segments.push(escapeSegment(at.segment));
  }
  return segments.length === 0 ? '' : `/${segments.reverse().join('/')}`;
}

export function parsePointer(pointer: string): string[] {
  return pointer === '' ? [] : pointer.slice(1).split('/').map(unescapeSegment);
}

const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;

/**
 * How paths are shown: `json` as `$.items[3].price` (`$["a b"]` for other keys), `xml` like XPath -
 * `/catalog/book[4]/@id` (1-based positions, `#text` as `text()`). Pointers (exports, rules) are the same for both.
 */
export type PathStyle = 'json' | 'xml';

/** One path step for display: an object key, or an array index (`*` for any). */
export function displaySegment(segment: string, isIndex: boolean, style: PathStyle): string {
  if (isIndex) {
    return segment === '*' ? '[*]' : style === 'xml' ? `[${Number(segment) + 1}]` : `[${segment}]`;
  }
  if (style === 'xml') {
    return segment === '#text' ? '/text()' : `/${segment}`;
  }
  return IDENTIFIER.test(segment) ? `.${segment}` : `[${JSON.stringify(segment)}]`;
}

/** A tree row label: a key (`price`, `@id`, `text()`), or a position (`[3]`, XML 1-based). */
export function segmentLabel(segment: string, isIndex: boolean, style: PathStyle): string {
  if (isIndex) {
    return displaySegment(segment, true, style);
  }
  return style === 'xml' && segment === '#text' ? 'text()' : segment;
}

const finishPath = (path: string, style: PathStyle) => (style === 'xml' ? path || '/' : `$${path}`);

/**
 * A pointer the way people read paths (see `PathStyle`). Whether a segment is an array index comes from the tree
 * the pointer points into.
 */
export function displayPath(pointer: string, root: JsonNode | null, style: PathStyle = 'json'): string {
  let out = '';
  let node: JsonNode | undefined = root ?? undefined;
  for (const segment of parsePointer(pointer)) {
    out += displaySegment(segment, node?.type === 'array', style);
    node = childOf(node, segment);
  }
  return finishPath(out, style);
}

/**
 * A pointer with array indices as `*` (`/items/3/price` -> `/items/*\/price`): walks the tree to tell indices from
 * object keys that are numbers.
 */
export function wildcardPointer(root: JsonNode | null, pointer: string): string {
  let container: JsonNode | undefined = root ?? undefined;
  let out = '';
  for (const segment of parsePointer(pointer)) {
    out += container?.type === 'array' ? '/*' : `/${escapeSegment(segment)}`;
    container = childOf(container, segment);
  }
  return out;
}

/** A wildcard pointer readable: `$.items[*].price`, `/catalog/book[*]/@price`. */
export function displayWildcard(pointer: string, style: PathStyle = 'json'): string {
  let out = '';
  for (const segment of parsePointer(pointer)) {
    out += displaySegment(segment, segment === '*', style);
  }
  return finishPath(out, style);
}

/** The node at a pointer, or undefined. */
export function nodeAt(root: JsonNode, pointer: string): JsonNode | undefined {
  let node: JsonNode | undefined = root;
  for (const segment of parsePointer(pointer)) {
    node = childOf(node, segment);
  }
  return node;
}

/** A container's element (array) or member (object, the last of duplicate keys), or undefined. */
export function childOf(container: JsonNode | undefined, segment: string): JsonNode | undefined {
  if (container?.type === 'array') {
    return container.items[Number(segment)];
  }
  if (container?.type === 'object') {
    const index = container.keys.lastIndexOf(segment);
    return index < 0 ? undefined : container.values[index];
  }
  return undefined;
}

/**
 * A short JSON rendering of a node for lists and tooltips, cut at `max` characters: scalars as they are,
 * containers compact (`{"a": 1, "b": [2, 3]}`), large ones summarized (`{12 keys}`).
 */
export function preview(node: JsonNode, max = 120): string {
  if (node.type === 'scalar') {
    return node.value.length > max ? `${node.value.slice(0, max - 1)}…` : node.value;
  }
  const parts: string[] = [];
  let length = 2;
  const isObject = node.type === 'object';
  const count = isObject ? node.keys.length : node.items.length;
  for (let i = 0; i < count; i++) {
    const child = (isObject ? node.values[i] : node.items[i]) as JsonNode;
    const inner =
      child.type === 'scalar'
        ? child.value
        : child.type === 'object'
          ? `{${child.keys.length === 0 ? '' : '…'}}`
          : `[${child.items.length === 0 ? '' : '…'}]`;
    const part = isObject ? `${JSON.stringify(node.keys[i])}: ${inner}` : inner;
    length += part.length + 2;
    if (length > max) {
      return isObject ? `{${count} ${count === 1 ? 'key' : 'keys'}}` : `[${count} ${count === 1 ? 'item' : 'items'}]`;
    }
    parts.push(part);
  }
  return isObject ? `{${parts.join(', ')}}` : `[${parts.join(', ')}]`;
}
