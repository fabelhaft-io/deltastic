import { compareBytes } from '../core/diff/bytes.ts';
import { compareTextFiles, type TextComparison } from '../core/diff/text/compare.ts';
import { ChangeList } from '../core/diff/text/changes.ts';
import { TextLayout } from '../core/diff/text/layout.ts';
import { TextSearch } from '../core/diff/text/search.ts';
import { LIMITS } from '../core/limits.ts';
import { linesToBlob, readForComparison } from '../core/reformat/prepare.ts';
import type { Handlers } from './dispatcher.ts';
import { StaleError, withTransfer, type DeltasticRequests } from './protocol.ts';

/** Rows per `rows` request at most - a page, not the file. */
const MAX_ROWS_PER_REQUEST = 2000;
const MAX_RULER_BUCKETS = 10_000;
const MAX_CHANGES_PER_REQUEST = 2000;

/**
 * The handlers of one worker, with its state: the comparison (from `compare`) and the current layout. Every
 * comparison runs in a fresh worker, so there is exactly one comparison per instance.
 */
export function createHandlers(): Handlers<DeltasticRequests> {
  let comparison: TextComparison | null = null;
  let layout: TextLayout | null = null;
  let layoutId = 0;
  let changeList: ChangeList | null = null;
  let search: TextSearch | null = null;
  let searchId = 0;

  const requireComparison = (): TextComparison => {
    if (!comparison) {
      throw new Error('no text comparison loaded');
    }
    return comparison;
  };
  const requireLayout = (id: number): TextLayout => {
    if (id !== layoutId || !layout) {
      throw new StaleError(`layout ${id} was replaced by layout ${layoutId}`);
    }
    return layout;
  };

  return {
    compare: {
      priority: 'work',
      async run({ a, b, names, options, reformat }, ctx) {
        comparison = null;
        layout = null;
        changeList = null;
        search = null;
        searchId++;
        if (a.size > LIMITS.text.hardBytes || b.size > LIMITS.text.hardBytes) {
          return { kind: 'bytes', reason: 'too-large', bytes: await compareBytes(a, b, ctx) };
        }
        const prepared = await readForComparison(a, b, names, reformat, ctx);
        if (prepared.kind === 'binary') {
          return { kind: 'bytes', reason: 'binary', bytes: await compareBytes(a, b, ctx) };
        }
        comparison = await compareTextFiles(prepared.a, prepared.b, options, ctx);
        return { kind: 'text', summary: comparison.summary, reformat: prepared.reformat };
      },
    },

    formatted: {
      priority: 'page',
      run({ side }) {
        return linesToBlob(requireComparison()[side === 'a' ? 'a' : 'b'].lines);
      },
    },

    layout: {
      priority: 'page',
      run({ mode, context, expanded }) {
        layout = new TextLayout(requireComparison(), {
          mode,
          context: context ?? Infinity,
          expanded: new Set(expanded),
        });
        layoutId++;
        return { layoutId, totalRows: layout.totalRows, changes: layout.changeRows.length };
      },
    },

    rows: {
      priority: 'page',
      async run({ layoutId: id, from, count }) {
        const rows = await requireLayout(id).rows(from, Math.min(count, MAX_ROWS_PER_REQUEST));
        return { from, rows };
      },
    },

    ruler: {
      priority: 'page',
      run({ layoutId: id, buckets }) {
        const marks = requireLayout(id).ruler(Math.min(Math.max(0, Math.floor(buckets)), MAX_RULER_BUCKETS));
        return withTransfer(marks, [marks.buffer]);
      },
    },

    navigate: {
      priority: 'page',
      run({ layoutId: id, row, direction }) {
        return requireLayout(id).navigate(row, direction);
      },
    },

    lineDetail: {
      priority: 'page',
      async run({ a, b }) {
        if (!layout) {
          throw new StaleError('no layout');
        }
        return layout.lineDetail(a, b);
      },
    },

    changeRow: {
      priority: 'page',
      run({ layoutId: id, number }) {
        return requireLayout(id).changeRow(number);
      },
    },

    changes: {
      priority: 'page',
      async run({ from, count, filter }) {
        changeList ??= new ChangeList(requireComparison());
        return { from, entries: await changeList.page(from, Math.min(count, MAX_CHANGES_PER_REQUEST), filter) };
      },
    },

    changeCounts: {
      priority: 'page',
      run() {
        changeList ??= new ChangeList(requireComparison());
        return changeList.counts();
      },
    },

    search: {
      priority: 'work',
      async run({ query, caseSensitive }, ctx) {
        const id = ++searchId;
        search = null;
        if (query === '') {
          return { searchId: id, total: 0 };
        }
        // a newer search (they interleave at checkpoints) makes this one stale
        const stale = () => {
          if (id !== searchId) {
            throw new StaleError('replaced by a newer search');
          }
        };
        const result = await TextSearch.run(requireComparison(), query, caseSensitive, {
          ...ctx,
          checkpoint: async () => {
            await ctx.checkpoint();
            stale();
          },
        });
        stale();
        search = result;
        return { searchId: id, total: result.total };
      },
    },

    searchHit: {
      priority: 'page',
      run({ layoutId: id, searchId: requested, target }) {
        const current = requireLayout(id);
        if (requested !== searchId) {
          throw new StaleError(`search ${requested} was replaced by search ${searchId}`);
        }
        if (!search) {
          return null;
        }
        const mode = current.options.mode;
        const index =
          'index' in target ? target.index : search.find(current.positionAt(target.row), target.direction, mode);
        const hit = index === null ? null : search.hit(index, mode);
        if (!hit) {
          return null;
        }
        return { ...hit, ...current.rowOf(hit.block, hit.offset, hit.side === 'b' ? 'b' : 'a') };
      },
    },
  };
}
