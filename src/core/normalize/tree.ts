import {
  childPath,
  parsePointer,
  type JsonArray,
  type JsonNode,
  type JsonObject,
  type PathRef,
} from '../model/tree.ts';
import { finish, hashString, lanes } from '../model/hash.ts';

/**
 * How arrays are compared, per path:
 * - `position`: order matters; elements are aligned like lines (an inserted element is one addition)
 * - `set`: order doesn't matter; equal elements are matched, the rest is removed / added
 * - `key`: elements are objects matched by the value of `key`; order changes are reported as moves
 */
export type ArrayMode = 'position' | 'set' | 'key';

export interface ArrayRule {
  /** JSON Pointer of the array; `*` matches any one segment (`/orders/*\/lines`) */
  path: string;
  mode: ArrayMode;
  /** the member identifying an element, for `key` */
  key?: string;
}

export interface TreeDiffOptions {
  /** JSON Pointers to leave out, `*` matching any one segment (`/items/*\/updatedAt`) */
  ignorePaths: string[];
  /** object keys compared case-insensitively */
  ignoreKeyCase: boolean;
  /** a member whose value is null, "", [] or {} counts as absent */
  emptyIsMissing: boolean;
  /** the first matching rule applies; arrays without one are compared by position */
  arrays: ArrayRule[];
  /**
   * the order of array elements doesn't count (XML: of repeated elements): arrays without a rule are compared as
   * sets, arrays matched by key report no moves; explicit `by position` rules still apply
   */
  ignoreOrder: boolean;
}

export const DEFAULT_TREE_DIFF_OPTIONS: TreeDiffOptions = {
  ignorePaths: [],
  ignoreKeyCase: false,
  emptyIsMissing: false,
  arrays: [],
  ignoreOrder: false,
};

interface Pattern {
  segments: string[];
}

const SCALAR_SEED: Record<string, number> = { string: 1, number: 2, boolean: 3, null: 4 };

/**
 * Applies the comparison options to trees: computes every node's `hash` (equal hash = equal subtree under the
 * options) and answers the per-path questions of the diff (ignored? which array rule? member key?).
 */
export class TreeNormalizer {
  readonly options: TreeDiffOptions;
  private readonly ignored = new Map<number, Pattern[]>();
  private readonly rules: Array<{ pattern: Pattern; rule: ArrayRule }>;

  constructor(options: TreeDiffOptions) {
    this.options = options;
    for (const path of options.ignorePaths) {
      const pattern = { segments: parsePointer(path) };
      const list = this.ignored.get(pattern.segments.length) ?? [];
      list.push(pattern);
      this.ignored.set(pattern.segments.length, list);
    }
    this.rules = options.arrays.map((rule) => ({ pattern: { segments: parsePointer(rule.path) }, rule }));
  }

  /** The key a member is compared by. */
  memberKey(key: string): string {
    return this.options.ignoreKeyCase ? key.toLowerCase() : key;
  }

  isIgnored(path: PathRef): boolean {
    const patterns = this.ignored.get(path.depth);
    return patterns !== undefined && patterns.some((pattern) => this.matches(pattern, path));
  }

  arrayRule(path: PathRef | null): ArrayRule | null {
    for (const { pattern, rule } of this.rules) {
      if (path ? this.matches(pattern, path) : pattern.segments.length === 0) {
        return rule;
      }
    }
    return null;
  }

  /** Whether a member value counts as absent (`emptyIsMissing`). */
  isAbsent(node: JsonNode): boolean {
    if (!this.options.emptyIsMissing) {
      return false;
    }
    if (node.type === 'scalar') {
      return node.kind === 'null' || node.value === '""';
    }
    return node.type === 'object' ? node.keys.length === 0 : node.items.length === 0;
  }

  /**
   * The members of an object that take part in the comparison, by member key (the last of duplicate keys wins,
   * also if it is absent: `{"a": 1, "a": null}` has no `a` with `emptyIsMissing`): ignored and absent ones are left
   * out.
   */
  members(node: JsonObject, path: PathRef | null): Map<string, number> {
    const members = new Map<string, number>();
    for (let i = 0; i < node.keys.length; i++) {
      const key = node.keys[i] as string;
      if (this.ignored.size > 0 && this.isIgnored(childPath(path, key))) {
        continue;
      }
      if (this.isAbsent(node.values[i] as JsonNode)) {
        members.delete(this.memberKey(key));
        continue;
      }
      members.set(this.memberKey(key), i);
    }
    return members;
  }

  /**
   * The value of the key member of an array element (`key` rules), as written: neither ignored paths nor
   * `emptyIsMissing` apply - the rule names the member explicitly, so it identifies the element even where its value
   * isn't compared. Only scalars identify; the last of duplicate keys wins. Undefined if there is none.
   */
  keyOf(node: JsonNode, key: string): string | undefined {
    if (node.type !== 'object') {
      return undefined;
    }
    const wanted = this.memberKey(key);
    for (let i = node.keys.length - 1; i >= 0; i--) {
      if (this.memberKey(node.keys[i] as string) === wanted) {
        const value = node.values[i] as JsonNode;
        return value.type === 'scalar' ? value.value : undefined;
      }
    }
    return undefined;
  }

  /** Computes the hashes of all nodes below `root` (iteratively); returns the number of nodes. */
  hash(root: JsonNode): number {
    interface Frame {
      node: JsonObject | JsonArray;
      path: PathRef | null;
      next: number;
    }
    let count = 0;
    const frames: Frame[] = [];
    const visit = (node: JsonNode, path: PathRef | null): void => {
      count++;
      if (node.type === 'scalar') {
        const [h1, h2] = hashString(node.value, SCALAR_SEED[node.kind] ?? 0);
        node.hash = finish(h1, h2);
      } else {
        frames.push({ node, path, next: 0 });
      }
    };
    visit(root, null);
    while (frames.length > 0) {
      const frame = frames[frames.length - 1] as Frame;
      const { node, path } = frame;
      const length = node.type === 'object' ? node.keys.length : node.items.length;
      if (frame.next < length) {
        const index = frame.next++;
        if (node.type === 'object') {
          visit(node.values[index] as JsonNode, childPath(path, node.keys[index] as string));
        } else {
          visit(node.items[index] as JsonNode, childPath(path, String(index)));
        }
        continue;
      }
      frames.pop();
      node.hash = node.type === 'object' ? this.objectHash(node, path) : this.arrayHash(node, path);
    }
    return count;
  }

  private objectHash(node: JsonObject, path: PathRef | null): number {
    // order-independent: a sum of (key, value) hashes
    let h1 = 0;
    let h2 = 0;
    for (const [key, index] of this.members(node, path)) {
      const [k1, k2] = hashString(key, 7);
      const [v1, v2] = lanes((node.values[index] as JsonNode).hash);
      const pair = finish(Math.imul(k1, 31) ^ v1, Math.imul(k2, 37) ^ v2);
      const [p1, p2] = lanes(pair);
      h1 = (h1 + p1) >>> 0;
      h2 = (h2 + p2) >>> 0;
    }
    return finish(h1 ^ 0x6f626a, h2 ^ 0x6f626a);
  }

  private arrayHash(node: JsonArray, path: PathRef | null): number {
    const mode = this.arrayRule(path)?.mode;
    const unordered = mode === 'set' || (this.options.ignoreOrder && mode !== 'position');
    let h1 = unordered ? 0 : 0x61727279;
    let h2 = unordered ? 0 : 0x61727279;
    for (const item of node.items) {
      const [v1, v2] = lanes(item.hash);
      if (unordered) {
        h1 = (h1 + v1) >>> 0;
        h2 = (h2 + v2) >>> 0;
      } else {
        h1 = Math.imul(h1 ^ v1, 0x01000193) >>> 0;
        h2 = Math.imul((h2 ^ v2) + 0x9e3779b9, 0x5bd1e995) >>> 0;
      }
    }
    return finish(h1 ^ (unordered ? 0x736574 : 0), h2 ^ node.items.length);
  }

  private matches(pattern: Pattern, path: PathRef): boolean {
    const { segments } = pattern;
    if (segments.length !== path.depth) {
      return false;
    }
    let at: PathRef | null = path;
    for (let i = segments.length - 1; i >= 0 && at; i--, at = at.parent) {
      const expected = segments[i] as string;
      if (expected !== '*' && expected !== at.segment && this.memberKey(expected) !== this.memberKey(at.segment)) {
        return false;
      }
    }
    return true;
  }
}

/**
 * Array rules as people type them, separated by `;` or line breaks: `/items by id`, `/tags as set`,
 * `/rows by position`, `by id` (the root array). Returns the rules, or the first problem.
 */
export function parseArrayRules(text: string): { rules: ArrayRule[]; error: string | null } {
  const rules: ArrayRule[] = [];
  for (const part of text.split(/[;\n]/)) {
    const rule = part.trim();
    if (rule === '') {
      continue;
    }
    // no path: the root array
    const match = /^(?:(\S+)\s+)?(?:by\s+(position|\S+)|as\s+set)$/i.exec(rule);
    const path = match?.[1] ?? '';
    if (!match || (path !== '' && !path.startsWith('/'))) {
      return { rules, error: `"${rule}": write "/path by key", "/path as set" or "/path by position"` };
    }
    const by = match[2];
    if (by === undefined) {
      rules.push({ path, mode: 'set' });
    } else if (by.toLowerCase() === 'position') {
      rules.push({ path, mode: 'position' });
    } else {
      rules.push({ path, mode: 'key', key: by });
    }
  }
  return { rules, error: null };
}

export function formatArrayRules(rules: ArrayRule[]): string {
  return rules
    .map(
      (rule) =>
        `${rule.path} ${rule.mode === 'key' ? `by ${rule.key ?? ''}` : rule.mode === 'set' ? 'as set' : 'by position'}`,
    )
    .join('; ');
}

/** Ignored paths as people type them: JSON Pointers separated by `,` or line breaks. */
export function parseIgnorePaths(text: string): { paths: string[]; error: string | null } {
  const paths = text
    .split(/[,\n]/)
    .map((path) => path.trim())
    .filter((path) => path !== '');
  const wrong = paths.find((path) => !path.startsWith('/'));
  return { paths, error: wrong ? `"${wrong}" is no JSON Pointer: paths start with "/", e.g. /items/*/updated` : null };
}
