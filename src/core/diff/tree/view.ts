import {
  childOf,
  displayPath,
  parsePointer,
  preview,
  segmentLabel,
  type JsonNode,
  type PathStyle,
} from '../../model/tree.ts';
import { RULER } from '../text/layout.ts';
import type { TreeChange, TreeChangeKind, TreeDiff } from './diff.ts';

/**
 * What the UI shows of a tree diff, page by page (CLAUDE.md, "Streaming view"): the tree collapsed to the changes
 * (only paths that lead to a change, with a count of the unchanged members left out) and the flat change list.
 */

export type TreeChangeFilter = TreeChangeKind | 'all';

export interface TreeRow {
  /** change-tree node, for expand / collapse */
  node: number;
  depth: number;
  /** `$`, a key, or `[3]` */
  label: string;
  /**
   * - `branch`: leads to changes below
   * - a change kind: this node itself changed (it may have changes below as well, e.g. a moved element)
   * - `unchanged`: "… N unchanged" for the members of a branch that are left out
   */
  kind: 'branch' | 'unchanged' | TreeChangeKind;
  /** changes at and below this node; for `unchanged`, the number left out */
  count: number;
  /** the node's own change (1-based number in the change list) */
  change: number | null;
  a: string | null;
  b: string | null;
  /** `moved`: where the element was in A */
  from: string | null;
  expandable: boolean;
  expanded: boolean;
}

export interface TreeChangeEntry {
  /** 1-based, the same in every filter */
  number: number;
  kind: TreeChangeKind;
  path: string;
  /** `$.items[3].price` */
  display: string;
  a: string | null;
  b: string | null;
  /** `moved`: the readable A path */
  from: string | null;
}

const PREVIEW_CHARS = 200;

interface ChangeNode {
  parent: number;
  /** the pointer segment (key or index) */
  segment: string;
  label: string;
  depth: number;
  children: number[];
  /** index into the change list, -1 for none */
  change: number;
  count: number;
  /** members / elements of the container that are not shown (no change below) */
  unchanged: number;
}

/** Builds the change tree once; layouts (expand state) are cheap to rebuild from it. */
export class TreeView {
  private readonly diff: TreeDiff;
  private readonly rootA: JsonNode | null;
  private readonly rootB: JsonNode | null;
  private readonly style: PathStyle;
  private readonly nodes: ChangeNode[] = [];
  /** per change: its node */
  private readonly nodeOfChange: Int32Array;
  private readonly kindCounts: Record<TreeChangeKind, number>;
  private readonly byKind = new Map<TreeChangeKind, number[]>();

  constructor(diff: TreeDiff, rootA: JsonNode | null, rootB: JsonNode | null, style: PathStyle = 'json') {
    this.diff = diff;
    this.rootA = rootA;
    this.rootB = rootB;
    this.style = style;
    this.kindCounts = { ...diff.stats };
    this.nodeOfChange = new Int32Array(diff.changes.length);
    this.nodes.push({
      parent: -1,
      segment: '',
      label: style === 'xml' ? '/' : '$',
      depth: 0,
      children: [],
      change: -1,
      count: 0,
      unchanged: 0,
    });
    const childIndex = new Map<string, number>();
    diff.changes.forEach((change, index) => {
      let node = 0;
      (this.nodes[0] as ChangeNode).count++;
      // walk B (A for what only A has) alongside, to tell array indices from keys
      let container: JsonNode | undefined = change.kind === 'removed' ? (rootA ?? undefined) : (rootB ?? undefined);
      const segments = parsePointer(change.path);
      const segmentsA = change.kind === 'removed' && change.pathA !== undefined ? parsePointer(change.pathA) : null;
      segments.forEach((segment, i) => {
        const last = i === segments.length - 1;
        const isIndex = container?.type === 'array';
        container = childOf(container, segmentsA?.[i] ?? segment);
        // what only A has is a leaf of its own: B's element at the same index is a different one
        const key = last && change.kind === 'removed' ? `${node}/removed/${segment}` : `${node}/${segment}`;
        let next = childIndex.get(key);
        // a node holds one change: a second one at the same place (removed [3] and added [3]) gets its own node
        if (next === undefined || (last && (this.nodes[next] as ChangeNode).change >= 0)) {
          next = this.nodes.length;
          this.nodes.push({
            parent: node,
            segment,
            label: segmentLabel(segment, isIndex, style),
            depth: i + 1,
            children: [],
            change: -1,
            count: 0,
            unchanged: 0,
          });
          (this.nodes[node] as ChangeNode).children.push(next);
          childIndex.set(key, next);
        }
        node = next;
        (this.nodes[node] as ChangeNode).count++;
      });
      (this.nodes[node] as ChangeNode).change = index;
      this.nodeOfChange[index] = node;
      const list = this.byKind.get(change.kind) ?? [];
      list.push(index);
      this.byKind.set(change.kind, list);
    });
    this.countUnchanged();
  }

  get changeCount(): number {
    return this.diff.changes.length;
  }

  counts(): Record<TreeChangeKind, number> {
    return { ...this.kindCounts };
  }

  /** The rows with `collapsed` nodes closed; everything else is open. */
  layout(collapsed: ReadonlySet<number>): TreeLayout {
    return new TreeLayout(this, collapsed);
  }

  /** A page of the change list (0-based `from` within the filter, or within `only`: change indices, e.g. a group). */
  changes(from: number, count: number, filter: TreeChangeFilter, only: number[] | null = null): TreeChangeEntry[] {
    const indices = only ?? (filter === 'all' ? null : (this.byKind.get(filter) ?? []));
    const total = indices ? indices.length : this.diff.changes.length;
    const entries: TreeChangeEntry[] = [];
    for (let i = from; i < Math.min(total, from + count); i++) {
      const index = indices ? (indices[i] as number) : i;
      entries.push(this.entry(index));
    }
    return entries;
  }

  entry(index: number): TreeChangeEntry {
    const change = this.diff.changes[index] as TreeChange;
    return {
      number: index + 1,
      kind: change.kind,
      path: change.path,
      display: displayPath(
        change.kind === 'removed' ? (change.pathA ?? change.path) : change.path,
        change.kind === 'removed' ? this.rootA : this.rootB,
        this.style,
      ),
      a: change.a ? preview(change.a, PREVIEW_CHARS) : null,
      b: change.b ? preview(change.b, PREVIEW_CHARS) : null,
      from:
        change.kind === 'moved' && change.pathA !== undefined
          ? displayPath(change.pathA, this.rootA, this.style)
          : null,
    };
  }

  /** The change tree node of change `number` (1-based), and its ancestors (to open them). */
  nodeOf(number: number): { node: number; ancestors: number[] } | null {
    const node = this.nodeOfChange[number - 1];
    if (node === undefined) {
      return null;
    }
    const ancestors: number[] = [];
    for (let at = (this.nodes[node] as ChangeNode).parent; at >= 0; at = (this.nodes[at] as ChangeNode).parent) {
      ancestors.push(at);
    }
    return { node, ancestors };
  }

  /** @internal for TreeLayout: the kind of a node's row, without building it */
  kindOf(index: number): TreeRow['kind'] {
    const change = (this.nodes[index] as ChangeNode).change;
    return change >= 0 ? (this.diff.changes[change] as TreeChange).kind : 'branch';
  }

  /** @internal for TreeLayout */
  nodeAt(index: number): ChangeNode {
    return this.nodes[index] as ChangeNode;
  }

  /** @internal for TreeLayout */
  row(index: number, expanded: boolean): TreeRow {
    const node = this.nodes[index] as ChangeNode;
    const change = node.change >= 0 ? (this.diff.changes[node.change] as TreeChange) : null;
    return {
      node: index,
      depth: node.depth,
      label: node.label,
      kind: change ? change.kind : 'branch',
      count: node.count,
      change: change ? node.change + 1 : null,
      a: change?.a ? preview(change.a, PREVIEW_CHARS) : null,
      b: change?.b ? preview(change.b, PREVIEW_CHARS) : null,
      from:
        change?.kind === 'moved' && change.pathA !== undefined
          ? displayPath(change.pathA, this.rootA, this.style)
          : null,
      expandable: node.children.length > 0,
      expanded: expanded && node.children.length > 0,
    };
  }

  /** For each branch: how many members of its container (in B) have no change below. Iterative (deep trees). */
  private countUnchanged(): void {
    const stack: Array<{ index: number; container: JsonNode | undefined }> = [
      { index: 0, container: this.rootB ?? undefined },
    ];
    while (stack.length > 0) {
      const { index, container } = stack.pop() as { index: number; container: JsonNode | undefined };
      const node = this.nodes[index] as ChangeNode;
      if (node.children.length === 0 || !container || container.type === 'scalar') {
        continue;
      }
      const size = container.type === 'object' ? new Set(container.keys).size : container.items.length;
      // members shown because of a change; what was only in A is not a member of B
      const shown = new Set<string>();
      for (const child of node.children) {
        if (this.kindOf(child) === 'removed') {
          continue;
        }
        const segment = (this.nodes[child] as ChangeNode).segment;
        shown.add(segment);
        stack.push({
          index: child,
          container: childOf(container, segment),
        });
      }
      node.unchanged = Math.max(0, size - shown.size);
    }
  }
}

/** The visible rows for one expand state: a depth-first walk, with "… N unchanged" after a branch's children. */
export class TreeLayout {
  private readonly view: TreeView;
  private readonly collapsed: ReadonlySet<number>;
  /** row -> node; `-(node + 1)` for the "unchanged" row of a node */
  private readonly order: number[] = [];

  constructor(view: TreeView, collapsed: ReadonlySet<number>) {
    this.view = view;
    this.collapsed = collapsed;
    const stack = [0];
    while (stack.length > 0) {
      const entry = stack.pop() as number;
      this.order.push(entry);
      if (entry < 0) {
        continue;
      }
      const node = view.nodeAt(entry);
      if (node.children.length === 0 || collapsed.has(entry)) {
        continue;
      }
      if (node.unchanged > 0) {
        stack.push(-(entry + 1));
      }
      for (let i = node.children.length - 1; i >= 0; i--) {
        stack.push(node.children[i] as number);
      }
    }
  }

  get totalRows(): number {
    return this.order.length;
  }

  rows(from: number, count: number): TreeRow[] {
    const rows: TreeRow[] = [];
    for (let i = from; i < Math.min(this.order.length, from + count); i++) {
      const entry = this.order[i] as number;
      if (entry >= 0) {
        rows.push(this.view.row(entry, !this.collapsed.has(entry)));
      } else {
        const node = this.view.nodeAt(-entry - 1);
        rows.push({
          node: -entry - 1,
          depth: node.depth + 1,
          label: '',
          kind: 'unchanged',
          count: node.unchanged,
          change: null,
          a: null,
          b: null,
          from: null,
          expandable: false,
          expanded: false,
        });
      }
    }
    return rows;
  }

  /** The row of a node, or -1 if it is hidden in a collapsed branch. */
  rowOf(node: number): number {
    return this.order.indexOf(node);
  }

  /** Per bucket of rows, flags as in the text view's ruler (`RULER`): removed = A side, added = B, else both. */
  ruler(buckets: number): Uint8Array {
    const marks = new Uint8Array(buckets);
    const total = this.order.length;
    if (total === 0 || buckets === 0) {
      return marks;
    }
    for (let i = 0; i < total; i++) {
      const entry = this.order[i] as number;
      if (entry < 0) {
        continue;
      }
      const kind = this.view.kindOf(entry);
      if (kind === 'branch') {
        continue;
      }
      const bucket = Math.min(buckets - 1, Math.floor((i / total) * buckets));
      marks[bucket] =
        (marks[bucket] as number) |
        (kind === 'added' ? RULER.INSERT : kind === 'removed' ? RULER.DELETE : RULER.REPLACE);
    }
    return marks;
  }
}
