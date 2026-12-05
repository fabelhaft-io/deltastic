import type { TaskContext } from '../../model/task.ts';
import type { LineSource } from '../../formats/text/source.ts';
import type { DiffBlock } from '../sequence.ts';
import type { TextComparison } from './compare.ts';
import type { LinePosition, ViewMode } from './layout.ts';

/** `both`: a line of an equal block (shown once in unified, on both sides in split) - one hit, not two. */
export type HitSide = 'both' | 'a' | 'b';

export interface SearchHit {
  /** 0-based, in the order of the view mode */
  index: number;
  total: number;
  block: number;
  offset: number;
  side: HitSide;
  /** line indices of the hit in A and B (null: not on that side) */
  a: number | null;
  b: number | null;
}

const SIDE = { both: 0, a: 1, b: 2 } as const;
const SIDES: HitSide[] = ['both', 'a', 'b'];
/** Lines between two checkpoints. */
const CHUNK = 8192;

/**
 * The lines of both files containing `query` (plain text, optionally ignoring case), as hits in diff order:
 * by block, then line, then side. Hits are kept in typed arrays, so even millions of them stay cheap.
 *
 * The order inside a replaced block depends on the view: side by side pairs A's and B's i-th lines in one row
 * (A1 B1 A2 B2), unified shows all of A, then all of B (A1 A2 B1 B2).
 */
export class TextSearch {
  readonly query: string;
  readonly caseSensitive: boolean;
  private readonly blocks: DiffBlock[];
  private readonly hitBlocks: Int32Array;
  private readonly hitOffsets: Int32Array;
  private readonly hitSides: Uint8Array;
  private unifiedOrder: Int32Array | null = null;

  private constructor(
    comparison: TextComparison,
    query: string,
    caseSensitive: boolean,
    hits: { blocks: number[]; offsets: number[]; sides: number[] },
  ) {
    this.blocks = comparison.blocks;
    this.query = query;
    this.caseSensitive = caseSensitive;
    this.hitBlocks = Int32Array.from(hits.blocks);
    this.hitOffsets = Int32Array.from(hits.offsets);
    this.hitSides = Uint8Array.from(hits.sides);
  }

  static async run(
    comparison: TextComparison,
    query: string,
    caseSensitive: boolean,
    ctx: TaskContext,
  ): Promise<TextSearch> {
    const needle = caseSensitive ? query : query.toLowerCase();
    const total = comparison.a.lines.length + comparison.b.lines.length;
    const matches = async (source: LineSource, done: number): Promise<Uint8Array> => {
      const result = new Uint8Array(source.length);
      for await (const { from, lines } of source.chunks(ctx)) {
        for (let i = 0; i < lines.length; i++) {
          if (i % CHUNK === 0) {
            ctx.progress('search', done + from + i, total);
            await ctx.checkpoint();
          }
          const line = lines[i] as string;
          if ((caseSensitive ? line : line.toLowerCase()).includes(needle)) {
            result[from + i] = 1;
          }
        }
      }
      return result;
    };
    const inA = needle === '' ? new Uint8Array(0) : await matches(comparison.a.lines, 0);
    const inB = needle === '' ? new Uint8Array(0) : await matches(comparison.b.lines, comparison.a.lines.length);
    ctx.progress('search', total, total);

    const hits = { blocks: [] as number[], offsets: [] as number[], sides: [] as number[] };
    const push = (block: number, offset: number, side: number) => {
      hits.blocks.push(block);
      hits.offsets.push(offset);
      hits.sides.push(side);
    };
    if (needle !== '') {
      let visited = 0;
      for (let k = 0; k < comparison.blocks.length; k++) {
        const block = comparison.blocks[k] as DiffBlock;
        const aCount = block.aEnd - block.aStart;
        const bCount = block.bEnd - block.bStart;
        const lines = Math.max(aCount, bCount);
        for (let offset = 0; offset < lines; offset++) {
          if (++visited % CHUNK === 0) {
            await ctx.checkpoint();
          }
          const hitA = offset < aCount && inA[block.aStart + offset] === 1;
          const hitB = offset < bCount && inB[block.bStart + offset] === 1;
          if (block.kind === 'equal') {
            if (hitA || hitB) {
              push(k, offset, SIDE.both);
            }
          } else {
            if (hitA) {
              push(k, offset, SIDE.a);
            }
            if (hitB) {
              push(k, offset, SIDE.b);
            }
          }
        }
      }
    }
    return new TextSearch(comparison, query, caseSensitive, hits);
  }

  get total(): number {
    return this.hitBlocks.length;
  }

  /** Hit number `index` (0-based) in the order of `mode`. */
  hit(index: number, mode: ViewMode): SearchHit | null {
    if (index < 0 || index >= this.total) {
      return null;
    }
    const i = this.order(mode, index);
    const block = this.hitBlocks[i] as number;
    const offset = this.hitOffsets[i] as number;
    const side = SIDES[this.hitSides[i] as number] as HitSide;
    const info = this.blocks[block] as DiffBlock;
    return {
      index,
      total: this.total,
      block,
      offset,
      side,
      a: side === 'b' ? null : info.aStart + offset,
      b: side === 'a' ? null : info.bStart + offset,
    };
  }

  /**
   * The index of the first hit at or after `position` (`next`), or of the last hit before it (`previous`);
   * null if there is none in that direction.
   */
  find(position: LinePosition, direction: 'next' | 'previous', mode: ViewMode): number | null {
    // first index whose key is >= position
    let low = 0;
    let high = this.total;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (this.compare(this.order(mode, mid), position, mode) < 0) {
        low = mid + 1;
      } else {
        high = mid;
      }
    }
    const index = direction === 'next' ? low : low - 1;
    return index >= 0 && index < this.total ? index : null;
  }

  /** Compares hit `i` (storage index) with a position, by the key of `mode`. */
  private compare(i: number, position: LinePosition, mode: ViewMode): number {
    const block = this.hitBlocks[i] as number;
    if (block !== position.block) {
      return block - position.block;
    }
    const offset = (this.hitOffsets[i] as number) - position.offset;
    const side = ((this.hitSides[i] as number) === SIDE.b ? 1 : 0) - (position.side === 'b' ? 1 : 0);
    return mode === 'split' ? offset || side : side || offset;
  }

  /** Storage index of the `index`-th hit in the order of `mode` (storage is in split order). */
  private order(mode: ViewMode, index: number): number {
    if (mode === 'split') {
      return index;
    }
    this.unifiedOrder ??= this.buildUnifiedOrder();
    return this.unifiedOrder[index] as number;
  }

  /** Per replaced block: all hits in A, then all in B (stable). Other blocks have a single side. */
  private buildUnifiedOrder(): Int32Array {
    const order = new Int32Array(this.total);
    let out = 0;
    for (let start = 0; start < this.total;) {
      let end = start;
      while (end < this.total && this.hitBlocks[end] === this.hitBlocks[start]) {
        end++;
      }
      for (let i = start; i < end; i++) {
        if (this.hitSides[i] !== SIDE.b) {
          order[out++] = i;
        }
      }
      for (let i = start; i < end; i++) {
        if (this.hitSides[i] === SIDE.b) {
          order[out++] = i;
        }
      }
      start = end;
    }
    return order;
  }
}
