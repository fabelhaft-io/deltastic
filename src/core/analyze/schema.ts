import type { TreeChange } from '../diff/tree/diff.ts';
import type { TaskContext } from '../model/task.ts';
import {
  displayWildcard,
  escapeSegment,
  parsePointer,
  segmentLabel,
  type JsonNode,
  type PathStyle,
} from '../model/tree.ts';

/**
 * The schema of two trees side by side (CLAUDE.md, "Visualizations"): every path with array indices as `*`, how
 * often it occurs on each side, with which types and array lengths, and how many changes lie at or below it. The
 * schema diff lists it; the icicle chart draws it, coloured by change density.
 *
 * Objects used as maps (ids or dates as keys) would give every key a path of its own: a path whose objects have
 * more than `MAP_KEYS` distinct keys turns into one `*` path for all of them.
 */

export type ValueType = 'object' | 'array' | 'string' | 'number' | 'boolean' | 'null';

export interface SchemaSide {
  /** how many values the path has on this side */
  count: number;
  types: Partial<Record<ValueType, number>>;
  /** arrays: shortest and longest, total of all lengths (for the average) */
  lengths: { min: number; max: number; total: number } | null;
}

export interface SchemaNode {
  /** wildcard pointer: `/items/*\/price`; the root is `` */
  pointer: string;
  /** `$.items[*].price` */
  display: string;
  /** the last step: `price`, `[*]`, `@id` (the root: `$` or `/`) */
  label: string;
  /** index of the parent in `nodes`, -1 for the root */
  parent: number;
  depth: number;
  a: SchemaSide;
  b: SchemaSide;
  /** changes at this path or below it */
  changes: number;
  /** weight in the icicle chart: the values at the leaves below (the larger side) */
  size: number;
  /** an object used as a map: its keys are collapsed into `*` */
  map: boolean;
}

export interface SchemaSummary {
  /** depth-first, parents before their children */
  nodes: SchemaNode[];
  /** more than `MAX_NODES` paths: the deeper ones are left out (their changes count for their ancestors) */
  truncated: boolean;
}

/**
 * Whether a change's wildcard pointer lies at or below a schema path. A `*` in the schema path matches any step
 * (array elements, and the keys of an object collapsed into a map).
 */
export function isUnder(pointer: string, schemaPointer: string): boolean {
  const steps = parsePointer(pointer);
  const prefix = parsePointer(schemaPointer);
  return prefix.length <= steps.length && prefix.every((step, i) => step === '*' || step === steps[i]);
}

/** Distinct keys at one path before its objects count as maps. */
export const MAP_KEYS = 100;
/** Paths at most. */
export const MAX_NODES = 5000;

interface Builder {
  segment: string;
  children: Map<string, Builder>;
  a: SchemaSide;
  b: SchemaSide;
  map: boolean;
  own: number;
}

const emptySide = (): SchemaSide => ({ count: 0, types: {}, lengths: null });
const newBuilder = (segment: string): Builder => ({
  segment,
  children: new Map(),
  a: emptySide(),
  b: emptySide(),
  map: false,
  own: 0,
});

function typeOf(node: JsonNode): ValueType {
  return node.type === 'scalar' ? node.kind : node.type;
}

function mergeSide(into: SchemaSide, from: SchemaSide): void {
  into.count += from.count;
  for (const [type, n] of Object.entries(from.types) as Array<[ValueType, number]>) {
    into.types[type] = (into.types[type] ?? 0) + n;
  }
  if (from.lengths) {
    into.lengths = into.lengths
      ? {
          min: Math.min(into.lengths.min, from.lengths.min),
          max: Math.max(into.lengths.max, from.lengths.max),
          total: into.lengths.total + from.lengths.total,
        }
      : { ...from.lengths };
  }
}

/** Folds `from` into `into`, children by segment. */
function merge(into: Builder, from: Builder): void {
  mergeSide(into.a, from.a);
  mergeSide(into.b, from.b);
  into.own += from.own;
  into.map ||= from.map;
  for (const [segment, child] of from.children) {
    const existing = into.children.get(segment);
    if (existing) {
      merge(existing, child);
    } else {
      into.children.set(segment, child);
    }
  }
}

class SchemaBuilder {
  readonly root = newBuilder('');
  nodes = 1;
  truncated = false;

  /**
   * Turns an object path into a map: its keys are collapsed into one `*` path. Only between objects - never while
   * children of the current object wait on the stack with their (then merged) builders.
   */
  collapse(parent: Builder): void {
    const star = newBuilder('*');
    for (const existing of parent.children.values()) {
      merge(star, existing);
    }
    parent.children = new Map([['*', star]]);
    parent.map = true;
    this.nodes = countNodes(this.root);
  }

  /** The child for a step, or null if the schema is full. */
  child(parent: Builder, segment: string, isIndex: boolean): Builder | null {
    const key = isIndex || parent.map ? '*' : segment;
    let child = parent.children.get(key);
    if (child) {
      return child;
    }
    if (this.nodes >= MAX_NODES) {
      this.truncated = true;
      return null;
    }
    child = newBuilder(key);
    parent.children.set(key, child);
    this.nodes++;
    return child;
  }

  async add(root: JsonNode | null, side: 'a' | 'b', ctx: TaskContext): Promise<void> {
    if (!root) {
      return;
    }
    const stack: Array<[JsonNode, Builder]> = [[root, this.root]];
    let visited = 0;
    while (stack.length > 0) {
      const [node, builder] = stack.pop() as [JsonNode, Builder];
      const stats = builder[side];
      stats.count++;
      const type = typeOf(node);
      stats.types[type] = (stats.types[type] ?? 0) + 1;
      if (node.type === 'array') {
        const length = node.items.length;
        stats.lengths = stats.lengths
          ? {
              min: Math.min(stats.lengths.min, length),
              max: Math.max(stats.lengths.max, length),
              total: stats.lengths.total + length,
            }
          : { min: length, max: length, total: length };
        for (let i = node.items.length - 1; i >= 0; i--) {
          const child = this.child(builder, String(i), true);
          if (child) {
            stack.push([node.items[i] as JsonNode, child]);
          }
        }
      } else if (node.type === 'object') {
        if (!builder.map) {
          // too many distinct keys at this path (with this object's): a map - every key becomes `*`
          let added = 0;
          for (const key of new Set(node.keys)) {
            added += builder.children.has(key) ? 0 : 1;
          }
          if (builder.children.size + added > MAP_KEYS) {
            this.collapse(builder);
          }
        }
        // children in document order (the schema lists them so), pushed last-first
        const children: Array<[JsonNode, Builder]> = [];
        node.keys.forEach((key, k) => {
          const child = this.child(builder, key, false);
          if (child) {
            children.push([node.values[k] as JsonNode, child]);
          }
        });
        for (let k = children.length - 1; k >= 0; k--) {
          stack.push(children[k] as [JsonNode, Builder]);
        }
      }
      if (++visited % 4096 === 0) {
        await ctx.checkpoint();
      }
    }
  }

  /** Counts a change at the deepest path the schema has for it. */
  count(pointer: string): void {
    let builder = this.root;
    for (const segment of parsePointer(pointer)) {
      const next = builder.children.get(segment) ?? builder.children.get('*');
      if (!next) {
        break;
      }
      builder = next;
    }
    builder.own++;
  }
}

function countNodes(root: Builder): number {
  let n = 0;
  const stack = [root];
  while (stack.length > 0) {
    const node = stack.pop() as Builder;
    n++;
    stack.push(...node.children.values());
  }
  return n;
}

/** The schema of both trees with the changes per path. */
export async function buildSchema(
  rootA: JsonNode | null,
  rootB: JsonNode | null,
  changes: readonly TreeChange[],
  style: PathStyle,
  ctx: TaskContext,
): Promise<SchemaSummary> {
  const schema = new SchemaBuilder();
  await schema.add(rootA, 'a', ctx);
  await schema.add(rootB, 'b', ctx);
  for (const change of changes) {
    schema.count(change.kind === 'removed' ? (change.pathA ?? change.path) : change.path);
  }

  // flatten depth-first; then changes and sizes bottom-up (children come after their parent)
  const nodes: SchemaNode[] = [];
  const own: number[] = [];
  const stack: Array<{ builder: Builder; parent: number; pointer: string; depth: number }> = [
    { builder: schema.root, parent: -1, pointer: '', depth: 0 },
  ];
  while (stack.length > 0) {
    const { builder, parent, pointer, depth } = stack.pop() as (typeof stack)[number];
    const index = nodes.length;
    const isIndex = builder.segment === '*';
    nodes.push({
      pointer,
      display: displayWildcard(pointer, style),
      label: parent < 0 ? (style === 'xml' ? '/' : '$') : segmentLabel(builder.segment, isIndex, style),
      parent,
      depth,
      a: builder.a,
      b: builder.b,
      changes: 0,
      size: 0,
      map: builder.map,
    });
    own.push(builder.own);
    const children = [...builder.children.values()];
    for (let i = children.length - 1; i >= 0; i--) {
      const child = children[i] as Builder;
      const segment = child.segment === '*' ? '*' : escapeSegment(child.segment);
      stack.push({ builder: child, parent: index, pointer: `${pointer}/${segment}`, depth: depth + 1 });
    }
  }
  const childSizes = new Array<number>(nodes.length).fill(0);
  const hasChildren = new Uint8Array(nodes.length);
  for (let i = nodes.length - 1; i >= 0; i--) {
    const node = nodes[i] as SchemaNode;
    node.changes += own[i] as number;
    node.size = hasChildren[i] ? (childSizes[i] as number) : Math.max(node.a.count, node.b.count);
    if (node.parent >= 0) {
      (nodes[node.parent] as SchemaNode).changes += node.changes;
      childSizes[node.parent] = (childSizes[node.parent] as number) + node.size;
      hasChildren[node.parent] = 1;
    }
  }
  return { nodes, truncated: schema.truncated };
}
