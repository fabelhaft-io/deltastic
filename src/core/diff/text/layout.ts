import type { DiffBlock } from '../sequence.ts';
import type { TextComparison, TextSide } from './compare.ts';
import { diffWords, type WordPart } from './words.ts';

export type ViewMode = 'split' | 'unified';

export interface LayoutOptions {
  mode: ViewMode;
  /** unchanged lines shown around each change; `Infinity` shows everything */
  context: number;
  /** equal blocks (by block index) the user unfolded */
  expanded: ReadonlySet<number>;
}

/** Characters of a line sent per row; the rest is available via {@link TextLayout.lineDetail}. */
export const ROW_MAX_CHARS = 1000;
/** Characters of a line sent for the detail panel. */
export const DETAIL_MAX_CHARS = 200_000;

export type RowKind = 'equal' | 'delete' | 'insert' | 'replace';

export interface RowLine {
  /** 0-based line index in its file */
  index: number;
  text: string;
  /** characters cut off at the end (0 = complete) - an estimate if `partial` */
  cut: number;
  /**
   * Index mode: the line is longer than what is read back from the file (`READ_LIMITS.lineBytes`), so not even the
   * detail panel can show all of it, and `cut` is estimated from its bytes (`LineSource.unread`).
   */
  partial?: true;
  /** word diff against the partner line, if useful */
  parts?: WordPart[];
}

export type Row =
  | { type: 'line'; kind: RowKind; a: RowLine | null; b: RowLine | null }
  | { type: 'fold'; block: number; hidden: number; aFrom: number; bFrom: number };

export type LineSide = 'a' | 'b';

/** A line by its place in the diff: block index, line offset within the block, side. Independent of the layout. */
export interface LinePosition {
  block: number;
  offset: number;
  side: LineSide;
}

/** Kinds of change per overview-ruler bucket, as bits. */
export const RULER = { DELETE: 1, INSERT: 2, REPLACE: 4 } as const;

type SegmentKind = 'equal' | 'fold' | 'delete' | 'insert' | 'replace' | 'replace-a' | 'replace-b';

interface Segment {
  rowStart: number;
  rows: number;
  kind: SegmentKind;
  block: number;
  /** first line of the segment (equal / fold / delete / insert), or of the whole block (replace*) */
  aStart: number;
  bStart: number;
  /** lines of the block on each side (replace*), hidden lines (fold) */
  aCount: number;
  bCount: number;
}

/**
 * The rows of one view of a text comparison, without materializing them: a list of segments (one per run of
 * rows), from which pages are cut on request. Building it is O(number of blocks).
 */
export class TextLayout {
  readonly totalRows: number;
  /** first row of every change, ascending */
  readonly changeRows: Int32Array;
  readonly options: LayoutOptions;
  private readonly comparison: TextComparison;
  private readonly segments: Segment[] = [];

  constructor(comparison: TextComparison, options: LayoutOptions) {
    this.comparison = comparison;
    this.options = options;
    const { blocks } = comparison;
    const changeRows: number[] = [];
    let row = 0;
    const push = (segment: Omit<Segment, 'rowStart'>) => {
      if (segment.rows > 0) {
        this.segments.push({ ...segment, rowStart: row });
        row += segment.rows;
      }
    };

    blocks.forEach((block, index) => {
      const aCount = block.aEnd - block.aStart;
      const bCount = block.bEnd - block.bStart;
      const base = { block: index, aStart: block.aStart, bStart: block.bStart, aCount, bCount };
      switch (block.kind) {
        case 'equal': {
          const lead = index === 0 ? 0 : options.context;
          const trail = index === blocks.length - 1 ? 0 : options.context;
          // folding a single line saves nothing
          if (options.expanded.has(index) || aCount <= lead + trail + 1) {
            push({ ...base, kind: 'equal', rows: aCount });
          } else {
            const hidden = aCount - lead - trail;
            push({ ...base, kind: 'equal', rows: lead });
            push({
              ...base,
              kind: 'fold',
              rows: 1,
              aStart: block.aStart + lead,
              bStart: block.bStart + lead,
              aCount: hidden,
              bCount: hidden,
            });
            push({ ...base, kind: 'equal', rows: trail, aStart: block.aEnd - trail, bStart: block.bEnd - trail });
          }
          return;
        }
        case 'delete':
          changeRows.push(row);
          push({ ...base, kind: 'delete', rows: aCount });
          return;
        case 'insert':
          changeRows.push(row);
          push({ ...base, kind: 'insert', rows: bCount });
          return;
        case 'replace':
          changeRows.push(row);
          if (options.mode === 'split') {
            push({ ...base, kind: 'replace', rows: Math.max(aCount, bCount) });
          } else {
            push({ ...base, kind: 'replace-a', rows: aCount });
            push({ ...base, kind: 'replace-b', rows: bCount });
          }
          return;
      }
    });
    this.totalRows = row;
    this.changeRows = Int32Array.from(changeRows);
  }

  /** Rows `[from, from + count)`, clipped to the layout, with word diffs for paired changed lines. */
  async rows(from: number, count: number): Promise<Row[]> {
    const end = Math.min(this.totalRows, from + count);
    const rows: Row[] = [];
    let s = this.segmentIndexAt(Math.max(0, from));
    for (let row = Math.max(0, from); row < end && s < this.segments.length; s++) {
      const segment = this.segments[s] as Segment;
      for (let i = row - segment.rowStart; i < segment.rows && row < end; i++, row++) {
        rows.push(await this.rowAt(segment, i));
      }
    }
    return rows;
  }

  /** One flag byte per bucket (see {@link RULER}): where in the layout the changes are. */
  ruler(buckets: number): Uint8Array {
    const result = new Uint8Array(buckets);
    if (this.totalRows === 0 || buckets === 0) {
      return result;
    }
    for (const segment of this.segments) {
      const flag =
        segment.kind === 'delete'
          ? RULER.DELETE
          : segment.kind === 'insert'
            ? RULER.INSERT
            : segment.kind.startsWith('replace')
              ? RULER.REPLACE
              : 0;
      if (flag === 0) {
        continue;
      }
      const first = Math.floor((segment.rowStart * buckets) / this.totalRows);
      const last = Math.floor(((segment.rowStart + segment.rows - 1) * buckets) / this.totalRows);
      for (let bucket = first; bucket <= last && bucket < buckets; bucket++) {
        result[bucket] = (result[bucket] as number) | flag;
      }
    }
    return result;
  }

  /** The first change after `row` (`next`) or before it (`previous`), with its number (1-based). */
  navigate(row: number, direction: 'next' | 'previous'): { row: number; number: number } | null {
    const starts = this.changeRows;
    let low = 0;
    let high = starts.length;
    // first change starting after `row`
    while (low < high) {
      const mid = (low + high) >>> 1;
      if ((starts[mid] as number) <= row) {
        low = mid + 1;
      } else {
        high = mid;
      }
    }
    let index = low;
    if (direction === 'previous') {
      // last change starting before `row`
      index = low - 1;
      while (index >= 0 && (starts[index] as number) >= row) {
        index--;
      }
    }
    return index >= 0 && index < starts.length ? { row: starts[index] as number, number: index + 1 } : null;
  }

  /** Full texts of one or two lines (up to {@link DETAIL_MAX_CHARS}) with their word diff, for the detail panel. */
  async lineDetail(aIndex: number | null, bIndex: number | null): Promise<{ a: RowLine | null; b: RowLine | null }> {
    const lineA = aIndex === null ? undefined : await this.comparison.a.lines.line(aIndex);
    const lineB = bIndex === null ? undefined : await this.comparison.b.lines.line(bIndex);
    const words =
      lineA !== undefined && lineB !== undefined && lineA !== lineB
        ? await diffWords(lineA, lineB, this.comparison.summary.options)
        : null;
    const line = (side: TextSide, index: number | null, text: string | undefined, parts: WordPart[] | undefined) =>
      index === null || text === undefined ? null : rowLine(side, index, text, DETAIL_MAX_CHARS, parts);
    return {
      a: line(this.comparison.a, aIndex, lineA, words?.a),
      b: line(this.comparison.b, bIndex, lineB, words?.b),
    };
  }

  /** First row of change `number` (1-based), or null. */
  changeRow(number: number): number | null {
    return number >= 1 && number <= this.changeRows.length ? (this.changeRows[number - 1] as number) : null;
  }

  /**
   * The row showing line `offset` of block `block` on `side`. A line hidden in a fold maps to the fold row, and
   * `folded` names the block to expand.
   */
  rowOf(block: number, offset: number, side: LineSide): { row: number; folded: number | null } {
    const info = this.comparison.blocks[block];
    if (!info) {
      return { row: block < 0 ? 0 : Math.max(0, this.totalRows - 1), folded: null };
    }
    let fallback: number | null = null;
    for (let s = this.firstSegmentOf(block); s < this.segments.length; s++) {
      const segment = this.segments[s] as Segment;
      if (segment.block !== block) {
        break;
      }
      fallback ??= segment.rowStart;
      // equal blocks have the same line offsets on both sides
      const start = segment.aStart - info.aStart;
      switch (segment.kind) {
        case 'equal':
          if (offset >= start && offset < start + segment.rows) {
            return { row: segment.rowStart + offset - start, folded: null };
          }
          break;
        case 'fold':
          if (offset >= start && offset < start + segment.aCount) {
            return { row: segment.rowStart, folded: block };
          }
          break;
        case 'replace-a':
          if (side === 'a') {
            return { row: segment.rowStart + Math.min(offset, segment.rows - 1), folded: null };
          }
          break;
        case 'replace-b':
          if (side === 'b') {
            return { row: segment.rowStart + Math.min(offset, segment.rows - 1), folded: null };
          }
          break;
        default:
          return { row: segment.rowStart + Math.min(offset, segment.rows - 1), folded: null };
      }
    }
    return { row: fallback ?? 0, folded: null };
  }

  /** The block, line offset and side shown in `row` - the inverse of {@link rowOf}, for "search from here". */
  positionAt(row: number): LinePosition {
    if (row < 0 || this.segments.length === 0) {
      return { block: -1, offset: 0, side: 'a' };
    }
    if (row >= this.totalRows) {
      return { block: this.comparison.blocks.length, offset: 0, side: 'a' };
    }
    const segment = this.segments[this.segmentIndexAt(row)] as Segment;
    const info = this.comparison.blocks[segment.block] as DiffBlock;
    const i = row - segment.rowStart;
    switch (segment.kind) {
      case 'equal':
        return { block: segment.block, offset: segment.aStart - info.aStart + i, side: 'a' };
      case 'fold':
        return { block: segment.block, offset: segment.aStart - info.aStart, side: 'a' };
      // an inserted line exists only in B: search hits there are on side B
      case 'insert':
      case 'replace-b':
        return { block: segment.block, offset: i, side: 'b' };
      default:
        return { block: segment.block, offset: i, side: 'a' };
    }
  }

  private firstSegmentOf(block: number): number {
    let low = 0;
    let high = this.segments.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if ((this.segments[mid] as Segment).block < block) {
        low = mid + 1;
      } else {
        high = mid;
      }
    }
    return low;
  }

  private segmentIndexAt(row: number): number {
    let low = 0;
    let high = this.segments.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >>> 1;
      if ((this.segments[mid] as Segment).rowStart <= row) {
        low = mid;
      } else {
        high = mid - 1;
      }
    }
    return low;
  }

  private async rowAt(segment: Segment, i: number): Promise<Row> {
    const { a, b } = this.comparison;
    switch (segment.kind) {
      case 'fold':
        return {
          type: 'fold',
          block: segment.block,
          hidden: segment.aCount,
          aFrom: segment.aStart,
          bFrom: segment.bStart,
        };
      case 'equal':
        return {
          type: 'line',
          kind: 'equal',
          a: rowLine(a, segment.aStart + i, await a.lines.line(segment.aStart + i)),
          b: rowLine(b, segment.bStart + i, await b.lines.line(segment.bStart + i)),
        };
      case 'delete':
        return {
          type: 'line',
          kind: 'delete',
          a: rowLine(a, segment.aStart + i, await a.lines.line(segment.aStart + i)),
          b: null,
        };
      case 'insert':
        return {
          type: 'line',
          kind: 'insert',
          a: null,
          b: rowLine(b, segment.bStart + i, await b.lines.line(segment.bStart + i)),
        };
      case 'replace':
      case 'replace-a':
      case 'replace-b': {
        // the i-th line of A pairs with the i-th line of B within the block
        const aIndex = i < segment.aCount ? segment.aStart + i : null;
        const bIndex = i < segment.bCount ? segment.bStart + i : null;
        const textA = aIndex === null ? undefined : await a.lines.line(aIndex);
        const textB = bIndex === null ? undefined : await b.lines.line(bIndex);
        const words =
          textA !== undefined && textB !== undefined
            ? await diffWords(textA, textB, this.comparison.summary.options)
            : null;
        const lineA =
          aIndex === null || textA === undefined ? null : rowLine(a, aIndex, textA, ROW_MAX_CHARS, words?.a);
        const lineB =
          bIndex === null || textB === undefined ? null : rowLine(b, bIndex, textB, ROW_MAX_CHARS, words?.b);
        if (segment.kind === 'replace-a') {
          return { type: 'line', kind: 'replace', a: lineA, b: null };
        }
        if (segment.kind === 'replace-b') {
          return { type: 'line', kind: 'replace', a: null, b: lineB };
        }
        return { type: 'line', kind: 'replace', a: lineA, b: lineB };
      }
    }
  }
}

/** A line of `side` as sent to the view: cut at `max` characters (or where reading it back stopped). */
function rowLine(
  side: TextSide,
  index: number,
  text: string,
  max: number = ROW_MAX_CHARS,
  parts?: WordPart[],
): RowLine {
  const unread = side.lines.unread(index);
  const line: RowLine = {
    index,
    text: text.length > max ? text.slice(0, max) : text,
    cut: Math.max(0, text.length - max) + unread,
  };
  if (unread > 0) {
    line.partial = true;
  }
  if (parts) {
    line.parts = truncateParts(parts, max);
  }
  return line;
}

function truncateParts(parts: WordPart[], max: number): WordPart[] {
  const result: WordPart[] = [];
  let remaining = max;
  for (const part of parts) {
    if (remaining <= 0) {
      break;
    }
    result.push(part.text.length > remaining ? { text: part.text.slice(0, remaining), changed: part.changed } : part);
    remaining -= part.text.length;
  }
  return result;
}
