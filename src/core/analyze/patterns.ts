import type { TreeChange, TreeChangeKind, TreeDiff } from '../diff/tree/diff.ts';
import { displayWildcard, preview, wildcardPointer, type JsonNode, type PathStyle } from '../model/tree.ts';

/**
 * Change patterns: the changes grouped by kind and path with array indices as wildcards (`$.items[*].price`), and
 * per group what the changes have in common - "all +5.0 %", "EUR → USD", "number → string (same value)". Turns
 * 5,000 changed prices into one line.
 */

export type Finding =
  /** numbers multiplied by `factor` (shown as a percentage) */
  | { type: 'scale'; factor: number; matched: number }
  /** numbers shifted by `delta` */
  | { type: 'shift'; delta: number; matched: number }
  /** the same few value pairs again and again */
  | { type: 'mapping'; pairs: Array<{ a: string; b: string; count: number }>; distinct: number; matched: number }
  /** the type changed, e.g. number → string; `sameValue`: `5` → `"5"` */
  | { type: 'type'; from: string; to: string; sameValue: number; matched: number }
  /** set to null / emptied, or the other way round */
  | { type: 'empty'; to: 'null' | 'empty' | 'filled'; matched: number }
  /** added / removed: always the same few values */
  | { type: 'values'; values: Array<{ value: string; count: number }>; matched: number };

export interface PatternGroup {
  /** index in `groups`, for requests */
  id: number;
  kind: TreeChangeKind;
  /** `/items/*\/price` */
  pointer: string;
  /** `$.items[*].price` */
  display: string;
  count: number;
  findings: Finding[];
  /** one sentence: what the group's changes have in common */
  summary: string;
}

/**
 * What a change list can be filtered to: a pattern group, or the changes at and below a path (`kind` null) chosen
 * in the schema views. `id` is passed back in change requests.
 */
export interface ChangeSelection {
  id: number;
  kind: TreeChangeKind | null;
  display: string;
  count: number;
}

export interface PatternAnalysis {
  /** largest first */
  groups: PatternGroup[];
  /** per group id: the change indices (0-based, in change-list order) */
  members: number[][];
}

/** Values shown per mapping / value list. */
const MAX_PAIRS = 5;
const PREVIEW = 60;

export function analyzePatterns(
  diff: TreeDiff,
  rootA: JsonNode | null,
  rootB: JsonNode | null,
  style: PathStyle = 'json',
): PatternAnalysis {
  const byKey = new Map<string, { kind: TreeChangeKind; pointer: string; members: number[] }>();
  diff.changes.forEach((change, index) => {
    const pointer = changeWildcard(change, rootA, rootB);
    const key = `${change.kind} ${pointer}`;
    const group = byKey.get(key);
    if (group) {
      group.members.push(index);
    } else {
      byKey.set(key, { kind: change.kind, pointer, members: [index] });
    }
  });
  const sorted = [...byKey.values()].sort((x, y) => y.members.length - x.members.length);
  const groups = sorted.map(({ kind, pointer, members }, id): PatternGroup => {
    const changes = members.map((index) => diff.changes[index] as TreeChange);
    const findings = detectFindings(kind, changes);
    return {
      id,
      kind,
      pointer,
      display: displayWildcard(pointer, style),
      count: members.length,
      findings,
      summary: describe(kind, members.length, findings),
    };
  });
  return { groups, members: sorted.map((group) => group.members) };
}

/** The change's pointer (in A for removed) with array indices as `*`. */
export function changeWildcard(change: TreeChange, rootA: JsonNode | null, rootB: JsonNode | null): string {
  return change.kind === 'removed'
    ? wildcardPointer(rootA, change.pathA ?? change.path)
    : wildcardPointer(rootB, change.path);
}

// --- detectors -----------------------------------------------------------------------------------------------

/** What a detector looks at: the old and the new value of a change. */
export interface ValuePair {
  a: JsonNode | null;
  b: JsonNode | null;
}

/** What a group of changes of one kind has in common, best first. Also used for table columns. */
export function detectFindings(kind: TreeChangeKind, changes: readonly ValuePair[]): Finding[] {
  if (kind === 'added' || kind === 'removed') {
    const values = repeatedValues(changes.map((change) => (kind === 'added' ? change.b : change.a)));
    return values ? [values] : [];
  }
  if (kind !== 'changed') {
    return [];
  }
  const findings: Finding[] = [];
  const numbers: Array<[number, number, string]> = [];
  for (const { a, b } of changes) {
    const x = a ? numberLiteral(a) : null;
    const y = b ? numberLiteral(b) : null;
    if (x !== null && y !== null) {
      numbers.push([Number(x), Number(y), y]);
    }
  }
  const arithmetic = numbers.length >= 2 ? numberPattern(numbers) : null;
  if (arithmetic) {
    findings.push(arithmetic);
  }
  findings.push(...typeChanges(changes), ...emptyChanges(changes));
  // a mapping only if nothing else explains every change (`0 → "0"` is a type change, not a mapping)
  if (findings.every((finding) => finding.matched < changes.length)) {
    const mapping = valueMapping(changes);
    if (mapping) {
      findings.push(mapping);
    }
  }
  // what explains the most changes first; on a tie the more specific finding (pushed first; the sort is stable)
  return findings.sort((x, y) => y.matched - x.matched);
}

const DECIMAL = /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

/**
 * A number's literal: a JSON number, or a string that holds a plain decimal (XML text and attributes are always
 * strings: `"9.50"`). Null for anything else, and for numbers a double can't hold.
 */
export function numberLiteral(node: JsonNode): string | null {
  if (node.type !== 'scalar') {
    return null;
  }
  const literal = node.kind === 'number' ? node.value : node.kind === 'string' ? unquote(node.value).trim() : null;
  return literal !== null && DECIMAL.test(literal) && Number.isFinite(Number(literal)) ? literal : null;
}

/** Half a unit in the last decimal place of a number literal: how far rounding may have moved it. */
function roundingTolerance(literal: string, value: number): number {
  const match = /^-?\d*(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(literal);
  const decimals = (match?.[1]?.length ?? 0) - Number(match?.[2] ?? 0);
  return Math.max(0.5 * 10 ** -decimals, Math.abs(value) * 1e-12) * (1 + 1e-9);
}

const median = (values: number[]): number => {
  const sorted = [...values].sort((x, y) => x - y);
  return sorted[Math.floor(sorted.length / 2)] as number;
};

/**
 * All (or most) numbers multiplied by the same factor or shifted by the same amount, allowing for rounding to the
 * decimals they are written with: 9.99 × 1.05 = 10.4895 is written 10.49.
 */
function numberPattern(numbers: Array<[number, number, string]>): Finding | null {
  const count = (predict: (x: number) => number) =>
    numbers.reduce(
      (matched, [x, y, literal]) => matched + (Math.abs(predict(x) - y) <= roundingTolerance(literal, y) ? 1 : 0),
      0,
    );
  let best: Finding | null = null;
  const consider = (finding: Finding) => {
    if (finding.matched >= Math.max(2, numbers.length / 2) && (!best || finding.matched > best.matched)) {
      best = finding;
    }
  };

  const ratios = numbers.filter(([x]) => x !== 0).map(([x, y]) => y / x);
  if (ratios.length >= 2) {
    const raw = median(ratios);
    // a round percentage (5.0 %, 2.5 %) if it explains as many numbers as the exact median
    for (const factor of [1 + Math.round((raw - 1) * 1000) / 1000, 1 + Math.round((raw - 1) * 10000) / 10000, raw]) {
      if (factor !== 1) {
        consider({ type: 'scale', factor, matched: count((x) => x * factor) });
      }
    }
  }
  const raw = median(numbers.map(([x, y]) => y - x));
  if (raw !== 0) {
    const rounded = Number(raw.toPrecision(10));
    consider({ type: 'shift', delta: rounded, matched: count((x) => x + rounded) });
  }
  return best;
}

/** The same few value pairs: `"EUR" → "USD"`. */
function valueMapping(changes: readonly ValuePair[]): Finding | null {
  if (changes.length < 2) {
    return null;
  }
  const pairs = new Map<string, { a: string; b: string; count: number }>();
  for (const { a, b } of changes) {
    if (a?.type !== 'scalar' || b?.type !== 'scalar') {
      continue;
    }
    const key = `${a.value}\u0000${b.value}`;
    const pair = pairs.get(key);
    if (pair) {
      pair.count++;
    } else {
      pairs.set(key, { a: preview(a, PREVIEW), b: preview(b, PREVIEW), count: 1 });
    }
  }
  const sorted = [...pairs.values()].sort((x, y) => y.count - x.count);
  const top = sorted.slice(0, MAX_PAIRS);
  const matched = top.reduce((sum, pair) => sum + pair.count, 0);
  // a mapping repeats: fewer distinct pairs than changes, and the top pairs cover most of them
  if (sorted.length === 0 || sorted.length >= changes.length || matched < changes.length / 2 || matched < 2) {
    return null;
  }
  return { type: 'mapping', pairs: top, distinct: sorted.length, matched };
}

const typeName = (node: JsonNode): string => (node.type === 'scalar' ? node.kind : node.type);

/** number → string and the like, and whether the value stayed the same (`5` → `"5"`). */
function typeChanges(changes: readonly ValuePair[]): Finding[] {
  const byTypes = new Map<string, { from: string; to: string; sameValue: number; matched: number }>();
  for (const { a, b } of changes) {
    if (!a || !b) {
      continue;
    }
    const from = typeName(a);
    const to = typeName(b);
    if (from === to || from === 'null' || to === 'null') {
      continue;
    }
    const key = `${from} ${to}`;
    const entry = byTypes.get(key) ?? { from, to, sameValue: 0, matched: 0 };
    entry.matched++;
    if (a.type === 'scalar' && b.type === 'scalar' && unquote(a.value) === unquote(b.value)) {
      entry.sameValue++;
    }
    byTypes.set(key, entry);
  }
  return [...byTypes.values()].sort((x, y) => y.matched - x.matched).map((entry) => ({ type: 'type', ...entry }));
}

const unquote = (literal: string): string => (literal.startsWith('"') ? (JSON.parse(literal) as string) : literal);

const isEmpty = (node: JsonNode): boolean =>
  node.type === 'scalar'
    ? node.value === '""'
    : node.type === 'object'
      ? node.keys.length === 0
      : node.items.length === 0;

/** Set to null / emptied, or filled where there was null or nothing. */
function emptyChanges(changes: readonly ValuePair[]): Finding[] {
  const counts = { null: 0, empty: 0, filled: 0 };
  for (const { a, b } of changes) {
    if (!a || !b) {
      continue;
    }
    const aNone = (a.type === 'scalar' && a.kind === 'null') || isEmpty(a);
    if (b.type === 'scalar' && b.kind === 'null') {
      counts.null++;
    } else if (isEmpty(b)) {
      counts.empty++;
    } else if (aNone) {
      counts.filled++;
    }
  }
  return (['null', 'empty', 'filled'] as const)
    .filter((to) => counts[to] > 0)
    .map((to) => ({ type: 'empty', to, matched: counts[to] }));
}

/** Added / removed values that repeat: always `null`, or one of a few. */
function repeatedValues(nodes: Array<JsonNode | null>): Finding | null {
  if (nodes.length < 2) {
    return null;
  }
  const values = new Map<string, { value: string; count: number }>();
  for (const node of nodes) {
    if (node?.type !== 'scalar') {
      continue;
    }
    const entry = values.get(node.value);
    if (entry) {
      entry.count++;
    } else {
      values.set(node.value, { value: preview(node, PREVIEW), count: 1 });
    }
  }
  const sorted = [...values.values()].sort((x, y) => y.count - x.count);
  const top = sorted.slice(0, 3);
  const matched = top.reduce((sum, entry) => sum + entry.count, 0);
  if (sorted.length === 0 || sorted.length >= nodes.length || matched < nodes.length / 2) {
    return null;
  }
  return { type: 'values', values: top, matched };
}

// --- descriptions --------------------------------------------------------------------------------------------

const VERBS: Record<TreeChangeKind, string> = {
  changed: 'changed',
  added: 'added',
  removed: 'removed',
  moved: 'moved',
};

/** `all +5.0 %`, or for some of the changes `+5.0 % (9 of 10)`. */
const qualify = (text: string, matched: number, count: number): string =>
  matched === count
    ? count === 1
      ? text
      : `all ${text}`
    : `${text} (${matched.toLocaleString('en')} of ${count.toLocaleString('en')})`;

/** `+5.0 %`, `-12.25 %` */
export function formatPercent(factor: number): string {
  const percent = (factor - 1) * 100;
  const short = percent.toFixed(1);
  const text = Math.abs(Number(short) - percent) < 1e-9 ? short : Number(percent.toFixed(4)).toString();
  return `${percent > 0 ? '+' : ''}${text} %`;
}

export function describeFinding(finding: Finding, count: number): string {
  return qualify(findingText(finding), finding.matched, count);
}

function findingText(finding: Finding): string {
  switch (finding.type) {
    case 'scale':
      return formatPercent(finding.factor);
    case 'shift':
      return `${finding.delta > 0 ? '+' : ''}${finding.delta}`;
    case 'mapping': {
      const pairs = finding.pairs.map(
        (pair) => `${pair.a} → ${pair.b}${finding.pairs.length > 1 ? ` (×${pair.count})` : ''}`,
      );
      const more = finding.distinct > finding.pairs.length ? `, ${finding.distinct - finding.pairs.length} more` : '';
      return `${pairs.join(', ')}${more}`;
    }
    case 'type': {
      const same =
        finding.sameValue === finding.matched
          ? ' (same value)'
          : finding.sameValue > 0
            ? ` (${finding.sameValue.toLocaleString('en')} with the same value)`
            : '';
      return `${finding.from} → ${finding.to}${same}`;
    }
    case 'empty':
      return { null: 'set to null', empty: 'emptied', filled: 'filled where empty or null' }[finding.to];
    case 'values':
      return finding.values
        .map((entry) => (finding.values.length > 1 ? `${entry.value} (×${entry.count})` : entry.value))
        .join(', ');
  }
}

/** `5,000 changed: all +5.0 %` */
export function describe(kind: TreeChangeKind, count: number, findings: Finding[]): string {
  const first = findings[0];
  const base = `${count.toLocaleString('en')} ${VERBS[kind]}`;
  return first ? `${base}: ${describeFinding(first, count)}` : base;
}
