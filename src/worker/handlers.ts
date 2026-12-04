import { analyzePatterns, type PatternAnalysis } from '../core/analyze/patterns.ts';
import { compareBytes } from '../core/diff/bytes.ts';
import { compareTextFiles, type TextComparison } from '../core/diff/text/compare.ts';
import { ChangeList } from '../core/diff/text/changes.ts';
import { TextLayout } from '../core/diff/text/layout.ts';
import { TextSearch } from '../core/diff/text/search.ts';
import { compareTreeFiles, SideError, treeFormats, type TreeComparison } from '../core/diff/tree/compare.ts';
import { exportTree } from '../core/diff/tree/export.ts';
import { TreeView, type TreeLayout } from '../core/diff/tree/view.ts';
import { FORMAT_NAMES } from '../core/formats/detect.ts';
import { LIMITS } from '../core/limits.ts';
import { linesToBlob, readForComparison } from '../core/reformat/prepare.ts';
import type { Handlers } from './dispatcher.ts';
import { StaleError, withTransfer, type DeltasticRequests } from './protocol.ts';

/** Rows per `rows` request at most - a page, not the file. */
const MAX_ROWS_PER_REQUEST = 2000;
const MAX_RULER_BUCKETS = 10_000;
const MAX_CHANGES_PER_REQUEST = 2000;
const MAX_TREE_ROWS_PER_REQUEST = 2000;
const MAX_PATTERN_GROUPS = 500;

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
  // a structural comparison (JSON) instead of a text one
  let tree: TreeComparison | null = null;
  // computed on the first request that needs it
  let patterns: PatternAnalysis | null = null;
  let treeView: TreeView | null = null;
  let treeLayout: TreeLayout | null = null;

  const requireComparison = (): TextComparison => {
    if (!comparison) {
      throw new Error('no text comparison loaded');
    }
    return comparison;
  };
  const requireTree = (): TreeView => {
    if (!treeView) {
      throw new Error('no structural comparison loaded');
    }
    return treeView;
  };
  const requirePatterns = (): PatternAnalysis => {
    if (!tree) {
      throw new Error('no structural comparison loaded');
    }
    patterns ??= analyzePatterns(tree.diff, tree.rootA, tree.rootB, tree.summary.style);
    return patterns;
  };
  const requireTreeLayout = (id: number): TreeLayout => {
    if (id !== layoutId || !treeLayout) {
      throw new StaleError(`layout ${id} was replaced by layout ${layoutId}`);
    }
    return treeLayout;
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
      async run({ a, b, names, options, reformat, structure }, ctx) {
        comparison = null;
        layout = null;
        changeList = null;
        search = null;
        searchId++;
        tree = null;
        patterns = null;
        treeView = null;
        treeLayout = null;
        if (a.size > LIMITS.text.hardBytes || b.size > LIMITS.text.hardBytes) {
          return { kind: 'bytes', reason: 'too-large', bytes: await compareBytes(a, b, ctx) };
        }
        let structureError: string | null = null;
        let formats = structure.enabled ? await treeFormats(a, b, names, reformat.format) : null;
        if (formats && Math.max(a.size, b.size) > LIMITS.tree.hardBytes) {
          formats = null;
          structureError = `the files are larger than ${LIMITS.tree.hardBytes / (1024 * 1024)} MiB, too large to compare by structure in the browser`;
        }
        if (formats) {
          try {
            tree = await compareTreeFiles(a, b, formats, structure, ctx);
            if (tree) {
              treeView = new TreeView(tree.diff, tree.rootA, tree.rootB, tree.summary.style);
              return { kind: 'tree', summary: tree.summary };
            }
          } catch (error) {
            if (!(error instanceof SideError)) {
              throw error;
            }
            const format = FORMAT_NAMES[formats[error.side === 'A' ? 'a' : 'b']];
            structureError = `${error.side} is not valid ${format} (${error.error.message})`;
          }
        }
        const prepared = await readForComparison(a, b, names, reformat, ctx);
        if (prepared.kind === 'binary') {
          return { kind: 'bytes', reason: 'binary', bytes: await compareBytes(a, b, ctx) };
        }
        comparison = await compareTextFiles(prepared.a, prepared.b, options, ctx);
        return { kind: 'text', summary: comparison.summary, reformat: prepared.reformat, structureError };
      },
    },

    treeLayout: {
      priority: 'page',
      run({ collapsed }) {
        treeLayout = requireTree().layout(new Set(collapsed));
        layoutId++;
        return { layoutId, totalRows: treeLayout.totalRows, changes: requireTree().changeCount };
      },
    },

    treeRows: {
      priority: 'page',
      run({ layoutId: id, from, count }) {
        return { from, rows: requireTreeLayout(id).rows(from, Math.min(count, MAX_TREE_ROWS_PER_REQUEST)) };
      },
    },

    treeRuler: {
      priority: 'page',
      run({ layoutId: id, buckets }) {
        const marks = requireTreeLayout(id).ruler(Math.min(Math.max(0, Math.floor(buckets)), MAX_RULER_BUCKETS));
        return withTransfer(marks, [marks.buffer]);
      },
    },

    treeNodeOf: {
      priority: 'page',
      run({ number }) {
        return requireTree().nodeOf(number);
      },
    },

    treeRowOf: {
      priority: 'page',
      run({ layoutId: id, node }) {
        return requireTreeLayout(id).rowOf(node);
      },
    },

    treeChanges: {
      priority: 'page',
      run({ from, count, filter, group }) {
        const only = group === null ? null : (requirePatterns().members[group] ?? []);
        return {
          from,
          entries: requireTree().changes(from, Math.min(count, MAX_CHANGES_PER_REQUEST), filter, only),
        };
      },
    },

    treePatterns: {
      priority: 'work',
      run({ limit }) {
        const { groups } = requirePatterns();
        return { groups: groups.slice(0, Math.min(limit, MAX_PATTERN_GROUPS)), total: groups.length };
      },
    },

    treeCounts: {
      priority: 'page',
      run() {
        return requireTree().counts();
      },
    },

    treeExport: {
      priority: 'work',
      run({ format, names }) {
        if (!tree) {
          throw new Error('no structural comparison loaded');
        }
        const { diff, rootA, rootB, summary } = tree;
        return exportTree({ diff, rootA, rootB, options: summary.options, names, style: summary.style }, format);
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
