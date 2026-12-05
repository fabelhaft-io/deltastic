import {
  childOf,
  childPath,
  displayPath,
  escapeSegment,
  nodeAt,
  parsePointer,
  type JsonNode,
  type PathRef,
  type PathStyle,
} from '../../model/tree.ts';
import { TreeNormalizer, type TreeDiffOptions } from '../../normalize/tree.ts';
import type { TreeChange, TreeDiff, TreeStats } from './diff.ts';

/**
 * The changes of a structural comparison as files: JSON (every change with its full values), CSV (one row per
 * change, for spreadsheets), JSON Patch (RFC 6902: the operations that turn A into B) and the changed elements of
 * A or B (the document pruned to what changed, see `exportChangedElements`).
 */

export type TreeExportFormat = 'json' | 'csv' | 'patch' | 'changed-a' | 'changed-b';

export interface TreeExportInput {
  diff: TreeDiff;
  /** how the CSV shows paths */
  style?: PathStyle;
  rootA: JsonNode | null;
  rootB: JsonNode | null;
  options: TreeDiffOptions;
  names: { a: string; b: string };
}

/** Collects output in chunks of about 64 KiB (not millions of tiny strings). */
class Writer {
  private readonly parts: string[] = [];
  private buffer = '';

  write(text: string): void {
    this.buffer += text;
    if (this.buffer.length >= 65536) {
      this.parts.push(this.buffer);
      this.buffer = '';
    }
  }

  blob(type: string): Blob {
    this.parts.push(this.buffer);
    this.buffer = '';
    return new Blob(this.parts, { type });
  }
}

/** JSON can't hold JSON5's Infinity and NaN: they are written as strings. */
function literal(node: JsonNode & { type: 'scalar' }): string {
  return node.kind === 'number' && /^(?:-?Infinity|NaN)$/.test(node.value) ? `"${node.value}"` : node.value;
}

/** A node as compact JSON, numbers exactly as compared. Iterative, for deep trees. */
export function serialize(node: JsonNode, out: { write(text: string): void }): void {
  interface Frame {
    node: JsonNode & { type: 'object' | 'array' };
    next: number;
  }
  const frames: Frame[] = [];
  const open = (child: JsonNode) => {
    if (child.type === 'scalar') {
      out.write(literal(child));
    } else {
      out.write(child.type === 'object' ? '{' : '[');
      frames.push({ node: child, next: 0 });
    }
  };
  open(node);
  while (frames.length > 0) {
    const frame = frames[frames.length - 1] as Frame;
    const container = frame.node;
    const length = container.type === 'object' ? container.keys.length : container.items.length;
    if (frame.next === length) {
      out.write(container.type === 'object' ? '}' : ']');
      frames.pop();
      continue;
    }
    const index = frame.next++;
    if (index > 0) {
      out.write(',');
    }
    if (container.type === 'object') {
      out.write(`${JSON.stringify(container.keys[index])}:`);
      open(container.values[index] as JsonNode);
    } else {
      open(container.items[index] as JsonNode);
    }
  }
}

export function serializeToString(node: JsonNode): string {
  let text = '';
  serialize(node, { write: (part) => (text += part) });
  return text;
}

export function exportTree(input: TreeExportInput, format: TreeExportFormat): Blob {
  switch (format) {
    case 'json':
      return exportJson(input);
    case 'csv':
      return exportCsv(input);
    case 'patch':
      return exportPatch(input);
    case 'changed-a':
      return exportChangedElements(input, 'a');
    case 'changed-b':
      return exportChangedElements(input, 'b');
  }
}

/** Where a change is: in B, or for what only A has, where it was in A. */
function locationOf(change: TreeChange): string {
  return change.kind === 'removed' ? (change.pathA ?? change.path) : change.path;
}

/**
 * `{"a", "b", "options", "stats", "changes": [{"kind", "path", "from"?, "a"?, "b"?}]}`, one change per line.
 * `path` is where the change is in B (for `removed`: where it was in A), `from` where a moved element was in A.
 */
function exportJson({ diff, options, names }: TreeExportInput): Blob {
  const out = new Writer();
  const stats: TreeStats = diff.stats;
  out.write(
    `{"a":${JSON.stringify(names.a)},"b":${JSON.stringify(names.b)},` +
      `"options":${JSON.stringify(options)},"stats":${JSON.stringify(stats)},"changes":[`,
  );
  diff.changes.forEach((change, index) => {
    out.write(`${index === 0 ? '' : ','}\n{"kind":"${change.kind}","path":${JSON.stringify(locationOf(change))}`);
    if (change.kind === 'moved' && change.pathA !== undefined) {
      out.write(`,"from":${JSON.stringify(change.pathA)}`);
    }
    if (change.a && change.kind !== 'moved') {
      out.write(',"a":');
      serialize(change.a, out);
    }
    if (change.b && change.kind !== 'moved') {
      out.write(',"b":');
      serialize(change.b, out);
    }
    out.write('}');
  });
  out.write('\n]}\n');
  return out.blob('application/json');
}

/** RFC 4180, with a BOM so spreadsheet programs read UTF-8. */
function csvField(text: string): string {
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/**
 * One row per change: number, kind, readable path, JSON Pointer, A, B (compact JSON), where a moved element was.
 * No cell can start a formula: values are JSON (strings quoted), paths start with `$` or `/`.
 */
function exportCsv({ diff, rootA, rootB, style = 'json' }: TreeExportInput): Blob {
  const out = new Writer();
  out.write('﻿number,kind,path,json_pointer,a,b,moved_from\r\n');
  diff.changes.forEach((change, index) => {
    const pointer = locationOf(change);
    const fields = [
      String(index + 1),
      change.kind,
      displayPath(pointer, change.kind === 'removed' ? rootA : rootB, style),
      pointer,
      change.a && change.kind !== 'moved' ? serializeToString(change.a) : '',
      change.b && change.kind !== 'moved' ? serializeToString(change.b) : '',
      change.kind === 'moved' && change.pathA !== undefined ? displayPath(change.pathA, rootA, style) : '',
    ];
    out.write(`${fields.map(csvField).join(',')}\r\n`);
  });
  return out.blob('text/csv');
}

/** Compares JSON Pointers in document order (array indices as numbers). */
function comparePointers(a: string[], b: string[]): number {
  const length = Math.min(a.length, b.length);
  for (let i = 0; i < length; i++) {
    const x = a[i] as string;
    const y = b[i] as string;
    if (x === y) {
      continue;
    }
    const isIndex = /^\d+$/.test(x) && /^\d+$/.test(y);
    if (isIndex) {
      return Number(x) - Number(y);
    }
    return x < y ? -1 : 1;
  }
  return a.length - b.length;
}

const parentOf = (pointer: string) => pointer.slice(0, pointer.lastIndexOf('/'));

/**
 * The JSON Patch that turns A into B, applied in this order:
 * 1. `replace` of changed values (at their A paths: the document is still A);
 * 2. `remove` of what only A has, last first (so the indices of what comes before stay valid);
 * 3. `add` of what only B has, first first: then everything before a B index is already in place, so B's indices
 *    are right. The path takes array indices from B, object keys from A (they differ with `ignoreKeyCase`).
 *
 * An array with moved elements is replaced as a whole (moves would make the indices of 2 and 3 wrong). An unordered
 * array (`set`, `ignoreOrder`) keeps A's order, with B's new elements at B's indices: an addition inside one of its
 * elements can't be addressed by B's index (its element sits elsewhere in the patched array), so that element is
 * replaced as a whole, at its A path. Differences the options hide (ignored paths, key case, empty = missing) are
 * not in the patch.
 */
function exportPatch({ diff, rootA, rootB, options }: TreeExportInput): Blob {
  const out = new Writer();
  let count = 0;
  const op = (kind: string, path: string, value?: JsonNode) => {
    out.write(`${count++ === 0 ? '[' : ','}\n{"op":"${kind}","path":${JSON.stringify(path)}`);
    if (value) {
      out.write(',"value":');
      serialize(value, out);
    }
    out.write('}');
  };
  const finish = () => {
    out.write(count === 0 ? '[]\n' : '\n]\n');
    return out.blob('application/json-patch+json');
  };

  if (!rootA || !rootB) {
    if (rootB) {
      op('add', '', rootB);
    }
    // the removal of the whole document can't be written as a patch
    return finish();
  }

  // arrays with moves: B pointer -> A pointer; nested ones are covered by the outer one
  const replaced = new Map<string, string>();
  // elements of unordered arrays with additions inside: B pointer -> A pointer
  const normalizer = new TreeNormalizer(options);
  for (const change of diff.changes) {
    if (change.kind === 'moved' && change.pathA !== undefined) {
      replaced.set(parentOf(change.path), parentOf(change.pathA));
    } else if (change.kind === 'added' && change.pathA !== undefined) {
      const element = unorderedElement(rootB, change.path, change.pathA, normalizer);
      if (element) {
        replaced.set(element.b, element.a);
      }
    }
  }
  const covered = (pointer: string, self: boolean): boolean => {
    if (replaced.size === 0 || (!self && pointer === '')) {
      return false;
    }
    for (let at = self ? pointer : parentOf(pointer); ; at = parentOf(at)) {
      if (replaced.has(at)) {
        return true;
      }
      if (at === '') {
        return false;
      }
    }
  };

  const removals: Array<{ pointer: string; segments: string[] }> = [];
  const additions: Array<{ change: TreeChange; segments: string[] }> = [];
  for (const [pointerB, pointerA] of replaced) {
    if (!covered(pointerB, false)) {
      const value = nodeAt(rootB, pointerB);
      if (value) {
        op('replace', pointerA, value);
      }
    }
  }
  for (const change of diff.changes) {
    // a removal's path ends in its A index, which may be the B index of a replaced element: only its parent counts
    if (covered(change.kind === 'removed' ? parentOf(change.path) : change.path, true)) {
      continue;
    }
    switch (change.kind) {
      case 'changed':
        op('replace', change.pathA ?? change.path, change.b ?? undefined);
        break;
      case 'removed': {
        const pointer = change.pathA ?? change.path;
        removals.push({ pointer, segments: parsePointer(pointer) });
        break;
      }
      case 'added':
        additions.push({ change, segments: parsePointer(change.path) });
        break;
      case 'moved':
        break;
    }
  }
  removals.sort((x, y) => comparePointers(y.segments, x.segments));
  for (const { pointer } of removals) {
    op('remove', pointer);
  }
  additions.sort((x, y) => comparePointers(x.segments, y.segments));
  for (const { change, segments } of additions) {
    op('add', documentPath(rootB, segments, change.pathA), change.b ?? undefined);
  }
  return finish();
}

/**
 * The innermost element of an unordered array (`set` rule, or `ignoreOrder` without a `position` rule) that holds an
 * addition below it - its B and A pointers - or null if no unordered array is above the addition's parent.
 */
function unorderedElement(
  rootB: JsonNode,
  pointerB: string,
  pointerA: string,
  normalizer: TreeNormalizer,
): { b: string; a: string } | null {
  const segmentsB = parsePointer(pointerB);
  // the addition's A pointer has its parent's A path (only its last segment is B's)
  const segmentsA = parsePointer(pointerA);
  let container: JsonNode | undefined = rootB;
  let path: PathRef | null = null;
  let found = -1;
  // up to the addition's parent: a segment below it is an element that holds the addition
  for (let i = 0; i < segmentsB.length - 1 && container; i++) {
    if (container.type === 'array') {
      const mode = normalizer.arrayRule(path)?.mode;
      if (mode === 'set' || (normalizer.options.ignoreOrder && mode !== 'position')) {
        found = i;
      }
    }
    const segment = segmentsB[i] as string;
    container = childOf(container, segment);
    path = childPath(path, segment);
  }
  if (found < 0) {
    return null;
  }
  const pointer = (segments: string[]) =>
    segments
      .slice(0, found + 1)
      .map((segment) => `/${escapeSegment(segment)}`)
      .join('');
  return { b: pointer(segmentsB), a: pointer(segmentsA) };
}

/** The path of an addition in the document being patched: indices from B, object keys from A. */
function documentPath(rootB: JsonNode, segmentsB: string[], pointerA: string | undefined): string {
  const segmentsA = pointerA === undefined ? segmentsB : parsePointer(pointerA);
  let container: JsonNode | undefined = rootB;
  let path = '';
  segmentsB.forEach((segment, i) => {
    const key = container?.type === 'array' ? segment : (segmentsA[i] ?? segment);
    path += `/${escapeSegment(key)}`;
    container = childOf(container, segment);
  });
  return path;
}

/** What the changed-elements export keeps of a node: all of it, or only the children listed (the way to changes). */
interface Keep {
  whole: boolean;
  children: Map<string, Keep>;
}

/**
 * One side's document with only what changed, as pretty-printed JSON in the document's own shape: every array keeps
 * only its elements with a change inside - each the outermost array element on the way to the change, complete (a
 * whole record of `products`, not just its changed `price`) - and objects outside them keep only the members that
 * lead to a change (a changed value there is kept as it is). An element that only one side has is only in that
 * side's file; a changed or moved one is in both, each as it is on that side. With no changes on a side its file is
 * the empty top-level container. Differences hidden by options are not changes, so they keep nothing.
 */
function exportChangedElements({ diff, rootA, rootB }: TreeExportInput, side: 'a' | 'b'): Blob {
  const out = new Writer();
  const root = side === 'a' ? rootA : rootB;
  if (!root) {
    out.write('null\n');
    return out.blob('application/json');
  }
  const top: Keep = { whole: false, children: new Map() };
  for (const change of diff.changes) {
    const location = changeLocation(change, side);
    if (location) {
      keepPath(top, root, location.pointer, location.self);
    }
  }
  writeKept(root, top.whole ? null : top, out);
  out.write('\n');
  return out.blob('application/json');
}

/**
 * Where a change is in one side's document: the changed node itself (`self`), or, for what only the other side has,
 * the container it would be in (which exists on this side, so only the way to it is kept).
 */
function changeLocation(change: TreeChange, side: 'a' | 'b'): { pointer: string; self: boolean } | null {
  if (side === 'b') {
    // a removal's path is B's parent plus A's key / index
    return change.kind === 'removed'
      ? { pointer: parentOf(change.path), self: false }
      : { pointer: change.path, self: true };
  }
  const pointerA = change.pathA ?? change.path;
  if (change.kind === 'added') {
    // an addition's A path is A's parent plus B's key / index; the whole document added: nothing on A's side
    return pointerA === '' ? null : { pointer: parentOf(pointerA), self: false };
  }
  return { pointer: pointerA, self: true };
}

/** Marks the way to a pointer; the first array element on the way, or else the node at the pointer if `self`, whole. */
function keepPath(top: Keep, root: JsonNode, pointer: string, self: boolean): void {
  let keep = top;
  let node: JsonNode | undefined = root;
  for (const segment of parsePointer(pointer)) {
    if (keep.whole || !node) {
      return;
    }
    let next = keep.children.get(segment);
    if (!next) {
      next = { whole: false, children: new Map() };
      keep.children.set(segment, next);
    }
    if (node.type === 'array') {
      // the element of an array that holds the change: all of it
      next.whole = true;
      return;
    }
    keep = next;
    node = childOf(node, segment);
  }
  if (self) {
    keep.whole = true;
  }
}

/** A node as pretty-printed JSON (2 spaces), with only what `keep` lists (null: all). Iterative, for deep trees. */
function writeKept(node: JsonNode, keep: Keep | null, out: Writer): void {
  interface Frame {
    node: JsonNode & { type: 'object' | 'array' };
    keep: Keep | null;
    indices: number[];
    next: number;
  }
  const frames: Frame[] = [];
  const segmentOf = (container: Frame['node'], index: number) =>
    container.type === 'object' ? (container.keys[index] as string) : String(index);
  const open = (child: JsonNode, childKeep: Keep | null) => {
    if (child.type === 'scalar') {
      out.write(literal(child));
      return;
    }
    const length = child.type === 'object' ? child.keys.length : child.items.length;
    const indices: number[] = [];
    for (let index = 0; index < length; index++) {
      if (!childKeep || childKeep.children.has(segmentOf(child, index))) {
        indices.push(index);
      }
    }
    if (indices.length === 0) {
      out.write(child.type === 'object' ? '{}' : '[]');
      return;
    }
    out.write(child.type === 'object' ? '{' : '[');
    frames.push({ node: child, keep: childKeep, indices, next: 0 });
  };
  open(node, keep);
  while (frames.length > 0) {
    const frame = frames[frames.length - 1] as Frame;
    const container = frame.node;
    if (frame.next === frame.indices.length) {
      out.write(`\n${'  '.repeat(frames.length - 1)}${container.type === 'object' ? '}' : ']'}`);
      frames.pop();
      continue;
    }
    const index = frame.indices[frame.next] as number;
    out.write(`${frame.next === 0 ? '' : ','}\n${'  '.repeat(frames.length)}`);
    frame.next++;
    const childKeep = frame.keep?.children.get(segmentOf(container, index)) ?? null;
    if (container.type === 'object') {
      out.write(`${JSON.stringify(container.keys[index])}: `);
      open(container.values[index] as JsonNode, childKeep?.whole ? null : childKeep);
    } else {
      open(container.items[index] as JsonNode, childKeep?.whole ? null : childKeep);
    }
  }
}
