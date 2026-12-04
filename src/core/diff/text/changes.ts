import type { DiffBlock } from '../sequence.ts';
import type { TextComparison } from './compare.ts';
import { diffWords, type WordPart } from './words.ts';

/** Unchanged characters kept around a changed word in a snippet. */
export const SNIPPET_CONTEXT = 24;
/** Characters of a snippet at most. */
export const SNIPPET_MAX_CHARS = 240;

/** A piece of a snippet; `gap` marks left-out unchanged text (rendered as an ellipsis). */
export interface SnippetPart extends WordPart {
  gap?: true;
}

/** `delete`: lines only in A (removed), `insert`: only in B (added), `replace`: lines of A became lines of B. */
export type ChangeKind = 'delete' | 'insert' | 'replace';

/** Which changes a list page shows. */
export type ChangeFilter = ChangeKind | 'all';

/** One change (a non-equal block) for the "changed values" list: where it is and what changed, in short. */
export interface ChangeEntry {
  /** 1-based, as in "change 3 of 12" - the same number in every filter */
  number: number;
  kind: ChangeKind;
  /** line ranges, 0-based, end exclusive */
  aStart: number;
  aEnd: number;
  bStart: number;
  bEnd: number;
  /** the first line of each side, reduced to the changed words with some context; null: no line on that side */
  a: SnippetPart[] | null;
  b: SnippetPart[] | null;
}

/** The changes of a comparison as a list, all or of one kind, cut into pages on request. */
export class ChangeList {
  private readonly comparison: TextComparison;
  /** block index of every change */
  private readonly changeBlocks: Int32Array;
  /** per kind: positions in `changeBlocks`, built on first use */
  private readonly byKind = new Map<ChangeKind, Int32Array>();

  constructor(comparison: TextComparison) {
    this.comparison = comparison;
    const blocks: number[] = [];
    comparison.blocks.forEach((block, index) => {
      if (block.kind !== 'equal') {
        blocks.push(index);
      }
    });
    this.changeBlocks = Int32Array.from(blocks);
  }

  get count(): number {
    return this.changeBlocks.length;
  }

  /** Number of changes per kind. */
  counts(): Record<ChangeKind, number> {
    return { replace: this.of('replace').length, delete: this.of('delete').length, insert: this.of('insert').length };
  }

  /** Entries `[from, from + count)` of the list for `filter`. */
  async page(from: number, count: number, filter: ChangeFilter = 'all'): Promise<ChangeEntry[]> {
    const positions = filter === 'all' ? null : this.of(filter);
    const total = positions ? positions.length : this.count;
    const entries: ChangeEntry[] = [];
    for (let i = Math.max(0, from); i < Math.min(total, from + count); i++) {
      entries.push(await this.entry(positions ? (positions[i] as number) : i));
    }
    return entries;
  }

  private of(kind: ChangeKind): Int32Array {
    let positions = this.byKind.get(kind);
    if (!positions) {
      const found: number[] = [];
      this.changeBlocks.forEach((block, position) => {
        if (this.comparison.blocks[block]?.kind === kind) {
          found.push(position);
        }
      });
      positions = Int32Array.from(found);
      this.byKind.set(kind, positions);
    }
    return positions;
  }

  private async entry(i: number): Promise<ChangeEntry> {
    const block = this.comparison.blocks[this.changeBlocks[i] as number] as DiffBlock;
    const lineA = block.aEnd > block.aStart ? (this.comparison.a.lines[block.aStart] as string) : null;
    const lineB = block.bEnd > block.bStart ? (this.comparison.b.lines[block.bStart] as string) : null;
    const words =
      lineA !== null && lineB !== null ? await diffWords(lineA, lineB, this.comparison.summary.options) : null;
    const snippet = (line: string | null, parts: WordPart[] | undefined) =>
      line === null ? null : parts ? compactParts(parts) : wholeLine(line);
    return {
      number: i + 1,
      kind: block.kind as ChangeKind,
      aStart: block.aStart,
      aEnd: block.aEnd,
      bStart: block.bStart,
      bEnd: block.bEnd,
      a: snippet(lineA, words?.a),
      b: snippet(lineB, words?.b),
    };
  }
}

/** A line without a word diff: trimmed, cut at {@link SNIPPET_MAX_CHARS}. */
function wholeLine(line: string): SnippetPart[] {
  return limit([{ text: line.trim(), changed: false }]);
}

/**
 * Keeps the changed parts of a word diff and only {@link SNIPPET_CONTEXT} unchanged characters around them;
 * longer unchanged runs become a gap. Leading indentation is dropped.
 */
export function compactParts(parts: WordPart[], context: number = SNIPPET_CONTEXT): SnippetPart[] {
  const result: SnippetPart[] = [];
  const gap: SnippetPart = { text: '…', changed: false, gap: true };
  parts.forEach((part, i) => {
    if (part.changed) {
      result.push(part);
      return;
    }
    const first = i === 0;
    const last = i === parts.length - 1;
    const text = first ? part.text.trimStart() : last ? part.text.trimEnd() : part.text;
    if (first && last) {
      result.push({ text, changed: false });
    } else if (first) {
      if (text.length > context) {
        result.push(gap, { text: text.slice(-context).trimStart(), changed: false });
      } else if (text !== '') {
        result.push({ text, changed: false });
      }
    } else if (last) {
      if (text.length > context) {
        result.push({ text: text.slice(0, context).trimEnd(), changed: false }, gap);
      } else if (text !== '') {
        result.push({ text, changed: false });
      }
    } else if (text.length > 2 * context + 1) {
      result.push({ text: text.slice(0, context).trimEnd(), changed: false }, gap, {
        text: text.slice(-context).trimStart(),
        changed: false,
      });
    } else {
      result.push({ text, changed: false });
    }
  });
  return limit(result);
}

function limit(parts: SnippetPart[]): SnippetPart[] {
  const result: SnippetPart[] = [];
  let remaining = SNIPPET_MAX_CHARS;
  for (const part of parts) {
    if (part.text.length > remaining) {
      if (remaining > 0) {
        result.push({ ...part, text: part.text.slice(0, remaining) });
      }
      result.push({ text: '…', changed: false, gap: true });
      break;
    }
    result.push(part);
    remaining -= part.text.length;
  }
  return result;
}
