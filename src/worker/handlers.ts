import { tableMoves, treeMoves } from '../core/analyze/moves.ts';
import {
  analyzePatterns,
  changeWildcard,
  type ChangeSelection,
  type PatternAnalysis,
  type ValuePair,
} from '../core/analyze/patterns.ts';
import { buildSchema, isUnder, type SchemaSummary } from '../core/analyze/schema.ts';
import { analyzeTablePatterns, columnStats, tableHeatmap, type ColumnStats } from '../core/analyze/table.ts';
import { summarizeValues } from '../core/analyze/values.ts';
import { cellOf } from '../core/model/table.ts';
import { JsonScalar, displayWildcard } from '../core/model/tree.ts';
import { ROW, type TableColumn } from '../core/diff/table/diff.ts';
import type { TreeChange } from '../core/diff/tree/diff.ts';
import { bothTables, compareTableFiles, type TableComparison } from '../core/diff/table/compare.ts';
import { exportTable } from '../core/diff/table/export.ts';
import { MAX_COLUMNS_PER_REQUEST, TableView, type TableLayout } from '../core/diff/table/view.ts';
import { compareWorkbookFiles } from '../core/diff/table/workbook.ts';
import { compareBytes, sameBytes } from '../core/diff/bytes.ts';
import { MemoryLines } from '../core/formats/text/source.ts';
import {
  compareIndexedFiles,
  compareTextFiles,
  type TextComparison,
  type TextDiffOptions,
} from '../core/diff/text/compare.ts';
import { ChangeList } from '../core/diff/text/changes.ts';
import { TextLayout } from '../core/diff/text/layout.ts';
import { TextSearch } from '../core/diff/text/search.ts';
import {
  compareTreeFiles,
  SideError,
  treeFormats,
  type StructureSettings,
  type TreeComparison,
} from '../core/diff/tree/compare.ts';
import { exportTree } from '../core/diff/tree/export.ts';
import { TreeView, type TreeLayout } from '../core/diff/tree/view.ts';
import { FORMAT_NAMES } from '../core/formats/detect.ts';
import { workbookText } from '../core/formats/xlsx/text.ts';
import { bothWorkbooks, readWorkbookSide, WorkbookError } from '../core/formats/xlsx/workbook.ts';
import { LIMITS } from '../core/limits.ts';
import { BudgetError } from '../core/model/budget.ts';
import type { TaskContext } from '../core/model/task.ts';
import { linesToBlob, readForComparison, type ReformatInfo } from '../core/reformat/prepare.ts';
import type { Handlers } from './dispatcher.ts';
import { StaleError, withTransfer, type Compared, type DeltasticRequests } from './protocol.ts';

/** Why files were compared as text instead of by structure, when the structural comparison ran out of budget. */
function overBudget(error: BudgetError): string {
  const count = error.limit >= 1_000_000 ? `${Math.round(error.limit / 1_000_000)} million` : String(error.limit);
  return error.what === 'values'
    ? `together they hold more than ${count} values, too many to compare by structure in the browser`
    : 'they differ in too many places to compare by structure in the browser';
}

/** A limit in decimal megabytes (1 MB = 1,000,000 bytes, like the sizes the UI shows), for messages. */
function megabytes(bytes: number): number {
  return bytes / 1_000_000;
}

/** Rows per `rows` request at most - a page, not the file. */
const MAX_ROWS_PER_REQUEST = 2000;
const MAX_RULER_BUCKETS = 10_000;
const MAX_CHANGES_PER_REQUEST = 2000;
const MAX_TREE_ROWS_PER_REQUEST = 2000;
const MAX_PATTERN_GROUPS = 500;
const MAX_HEATMAP_BUCKETS = 2000;
/** Ids of path selections (`treeSelect`) start here, above any pattern group id. */
const PATH_SELECTION = 1 << 20;

/** What Reformat reports for workbooks compared as text: their sheets as tab-separated values. */
const WORKBOOK_TEXT: ReformatInfo = {
  detected: { a: null, b: null },
  minified: { a: false, b: false },
  format: null,
  applied: 'off',
  reason: 'workbook',
  notes: [],
  error: null,
  csv: null,
};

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
  let schema: SchemaSummary | null = null;
  // per change: its pointer with array indices as `*`; path selections by id - PATH_SELECTION
  let changePointers: string[] | null = null;
  let pathSelections: number[][] = [];
  const pathIds = new Map<string, number>();
  // a table comparison (CSV, or the current sheet of a workbook)
  let table: TableComparison | null = null;
  // Excel: all sheets, `table` is one of them
  let sheets: TableComparison[] | null = null;
  let tableView: TableView | null = null;
  let tableLayout: TableLayout | null = null;
  let tablePatterns: PatternAnalysis | null = null;
  let tableStats: ColumnStats[] | null = null;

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
  /** The changes of a pattern group or a path selection. */
  const treeMembers = (id: number): number[] =>
    id >= PATH_SELECTION ? (pathSelections[id - PATH_SELECTION] ?? []) : (requirePatterns().members[id] ?? []);
  const requireTreeLayout = (id: number): TreeLayout => {
    if (id !== layoutId || !treeLayout) {
      throw new StaleError(`layout ${id} was replaced by layout ${layoutId}`);
    }
    return treeLayout;
  };
  const requireTable = (): TableView => {
    if (!tableView) {
      throw new Error('no table comparison loaded');
    }
    return tableView;
  };
  const requireTablePatterns = (): PatternAnalysis => {
    tablePatterns ??= analyzeTablePatterns(requireTable());
    return tablePatterns;
  };
  const requireTableLayout = (id: number): TableLayout => {
    if (id !== layoutId || !tableLayout) {
      throw new StaleError(`layout ${id} was replaced by layout ${layoutId}`);
    }
    return tableLayout;
  };
  const requireLayout = (id: number): TextLayout => {
    if (id !== layoutId || !layout) {
      throw new StaleError(`layout ${id} was replaced by layout ${layoutId}`);
    }
    return layout;
  };

  /** Makes this table (a CSV comparison or a sheet) the current one; layouts and patterns start over. */
  const showTable = (shown: TableComparison) => {
    table = shown;
    tableView = new TableView(shown.diff, shown.a, shown.b);
    tableLayout = null;
    tablePatterns = null;
    tableStats = null;
  };

  /**
   * Excel workbooks: by structure (`byStructure`) sheet by sheet as tables, else as text - every sheet as
   * tab-separated values, with the formulas instead of the values if `tableSettings.formulas` says so. A side that
   * isn't a readable workbook leaves only the byte comparison.
   */
  const compareWorkbooks = async (
    a: Blob,
    b: Blob,
    tableSettings: StructureSettings['table'],
    byStructure: boolean,
    options: TextDiffOptions,
    ctx: TaskContext,
  ): Promise<Compared> => {
    const limit = LIMITS.xlsx.hardBytes;
    if (Math.max(a.size, b.size) > limit) {
      const problem = `Excel workbooks larger than ${megabytes(limit)} MB are too large to compare in the browser, so they were compared byte by byte.`;
      return { kind: 'bytes', reason: 'too-large', bytes: await compareBytes(a, b, ctx), problem };
    }
    try {
      if (byStructure) {
        const workbook = await compareWorkbookFiles(a, b, tableSettings, { remaining: LIMITS.xlsx.unpackBytes }, ctx);
        // the first sheet with changes
        const first = workbook.sheets.find((sheet) => sheet.summary.changes > 0) ?? workbook.sheets[0];
        if (first) {
          sheets = workbook.sheets;
          showTable(first);
          return { kind: 'table', summary: first.summary };
        }
      }
      const settings = { formulas: tableSettings.formulas };
      const budget = { remaining: LIMITS.xlsx.unpackBytes };
      const textA = workbookText(await readWorkbookSide(a, 'A', settings, budget, ctx));
      const textB = workbookText(await readWorkbookSide(b, 'B', settings, budget, ctx));
      comparison = await compareTextFiles(textA, textB, options, ctx);
      return { kind: 'text', summary: comparison.summary, reformat: WORKBOOK_TEXT, structureError: null };
    } catch (error) {
      if (!(error instanceof WorkbookError)) {
        throw error;
      }
      const problem = `${error.message}, so the files were compared byte by byte.`;
      const reason = error.tooLarge ? 'too-large' : 'binary';
      return { kind: 'bytes', reason, bytes: await compareBytes(a, b, ctx), problem };
    }
  };

  const compareFiles = async (
    { a, b, names, options, reformat, structure }: DeltasticRequests['compare']['params'],
    ctx: TaskContext,
  ): Promise<Compared> => {
    comparison = null;
    layout = null;
    changeList = null;
    search = null;
    searchId++;
    tree = null;
    patterns = null;
    treeView = null;
    treeLayout = null;
    schema = null;
    changePointers = null;
    pathSelections = [];
    pathIds.clear();
    table = null;
    sheets = null;
    tableView = null;
    tableLayout = null;
    tablePatterns = null;
    if (await bothWorkbooks(a, b, names)) {
      return compareWorkbooks(a, b, structure.table, structure.enabled, options, ctx);
    }
    if (a.size > LIMITS.text.hardBytes || b.size > LIMITS.text.hardBytes) {
      return { kind: 'bytes', reason: 'too-large', bytes: await compareBytes(a, b, ctx), problem: null };
    }
    let structureError: string | null = null;
    const tooLarge = (limit: number) =>
      `the files are larger than ${megabytes(limit)} MB, too large to compare by structure in the browser`;
    let formats = structure.enabled ? await treeFormats(a, b, names, reformat.format) : null;
    if (formats && Math.max(a.size, b.size) > LIMITS.tree.hardBytes) {
      formats = null;
      structureError = tooLarge(LIMITS.tree.hardBytes);
    }
    let delimiters = structure.enabled && !formats ? await bothTables(a, b, names, reformat.format) : null;
    if (delimiters && Math.max(a.size, b.size) > LIMITS.table.hardBytes) {
      delimiters = null;
      structureError = tooLarge(LIMITS.table.hardBytes);
    }
    if (delimiters) {
      try {
        table = await compareTableFiles(a, b, delimiters, structure.table, ctx);
        if (table) {
          showTable(table);
          return { kind: 'table', summary: table.summary };
        }
      } catch (error) {
        if (!(error instanceof SideError)) {
          throw error;
        }
        structureError = `${error.side} is not valid CSV (${error.error.message})`;
      }
    }
    if (formats) {
      try {
        tree = await compareTreeFiles(a, b, formats, structure, ctx);
        if (tree) {
          treeView = new TreeView(tree.diff, tree.rootA, tree.rootB, tree.summary.style);
          return { kind: 'tree', summary: tree.summary };
        }
      } catch (error) {
        if (error instanceof BudgetError) {
          structureError = overBudget(error);
        } else if (error instanceof SideError) {
          const format = FORMAT_NAMES[formats[error.side === 'A' ? 'a' : 'b']];
          structureError = `${error.side} is not valid ${format} (${error.error.message})`;
        } else {
          throw error;
        }
      }
    }
    const prepared = await readForComparison(a, b, names, reformat, ctx);
    if (prepared.kind === 'indexed') {
      comparison = await compareIndexedFiles(a, b, options, ctx);
      if (comparison) {
        return { kind: 'text', summary: comparison.summary, reformat: prepared.reformat, structureError };
      }
    }
    if (prepared.kind !== 'text') {
      return { kind: 'bytes', reason: 'binary', bytes: await compareBytes(a, b, ctx), problem: null };
    }
    comparison = await compareTextFiles(prepared.a, prepared.b, options, ctx);
    return { kind: 'text', summary: comparison.summary, reformat: prepared.reformat, structureError };
  };

  return {
    compare: {
      priority: 'work',
      async run(request, ctx) {
        const result = await compareFiles(request, ctx);
        const identicalBytes =
          result.kind === 'bytes' ? result.bytes.identical : await sameBytes(request.a, request.b, ctx);
        return { ...result, identicalBytes };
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
        const only = group === null ? null : treeMembers(group);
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

    treeValues: {
      priority: 'work',
      run({ group }) {
        const info = requirePatterns().groups[group];
        if (!tree || !info) {
          throw new Error(`no pattern group ${group}`);
        }
        const { changes } = tree.diff;
        const pairs: ValuePair[] = treeMembers(group).map((index) => changes[index] as TreeChange);
        return summarizeValues(info.kind, pairs);
      },
    },

    treeSchema: {
      priority: 'work',
      async run(_, ctx) {
        if (!tree) {
          throw new Error('no structural comparison loaded');
        }
        schema ??= await buildSchema(tree.rootA, tree.rootB, tree.diff.changes, tree.summary.style, ctx);
        return schema;
      },
    },

    treeSelect: {
      priority: 'work',
      run({ pointer }): ChangeSelection {
        if (!tree) {
          throw new Error('no structural comparison loaded');
        }
        const { diff, rootA, rootB, summary } = tree;
        changePointers ??= diff.changes.map((change) => changeWildcard(change, rootA, rootB));
        // the same path again: the same selection (ids stay valid while a list shows them)
        let index = pathIds.get(pointer);
        if (index === undefined) {
          const members: number[] = [];
          changePointers.forEach((changePointer, change) => {
            if (isUnder(changePointer, pointer)) {
              members.push(change);
            }
          });
          index = pathSelections.push(members) - 1;
          pathIds.set(pointer, index);
        }
        return {
          id: PATH_SELECTION + index,
          kind: null,
          display: displayWildcard(pointer, summary.style),
          count: (pathSelections[index] as number[]).length,
        };
      },
    },

    treeMoves: {
      priority: 'work',
      run({ group }) {
        if (!tree) {
          throw new Error('no structural comparison loaded');
        }
        const { diff, rootA, rootB, summary } = tree;
        const changes =
          group === null ? diff.changes : treeMembers(group).map((index) => diff.changes[index] as TreeChange);
        return treeMoves(changes, rootA, rootB, summary.style);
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

    tableLayout: {
      priority: 'page',
      run({ changesOnly, expanded }) {
        tableLayout = requireTable().layout(changesOnly, new Set(expanded));
        layoutId++;
        return { layoutId, totalRows: tableLayout.totalRows, changes: requireTable().changeCount };
      },
    },

    tableRows: {
      priority: 'page',
      run({ layoutId: id, from, count, columns }) {
        const rows = requireTableLayout(id).rows(
          from,
          Math.min(count, MAX_TREE_ROWS_PER_REQUEST),
          columns.slice(0, MAX_COLUMNS_PER_REQUEST),
        );
        return { from, rows };
      },
    },

    tableRuler: {
      priority: 'page',
      run({ layoutId: id, buckets }) {
        const marks = requireTableLayout(id).ruler(Math.min(Math.max(0, Math.floor(buckets)), MAX_RULER_BUCKETS));
        return withTransfer(marks, [marks.buffer]);
      },
    },

    tableColumns: {
      priority: 'page',
      run() {
        return requireTable().columns();
      },
    },

    tableLocate: {
      priority: 'page',
      run({ layoutId: id, number }) {
        const current = requireTableLayout(id);
        const at = requireTable().locate(number);
        return at ? { row: at.merged < 0 ? -1 : current.rowOf(at.merged), column: at.column } : null;
      },
    },

    tableChanges: {
      priority: 'page',
      run({ from, count, filter, group }) {
        const only = group === null ? null : (requireTablePatterns().members[group] ?? []);
        return {
          from,
          entries: requireTable().changes(from, Math.min(count, MAX_CHANGES_PER_REQUEST), filter, only),
        };
      },
    },

    tableCounts: {
      priority: 'page',
      run() {
        return requireTable().counts();
      },
    },

    tablePatterns: {
      priority: 'work',
      run({ limit }) {
        const { groups } = requireTablePatterns();
        return { groups: groups.slice(0, Math.min(limit, MAX_PATTERN_GROUPS)), total: groups.length };
      },
    },

    tableValues: {
      priority: 'work',
      run({ group }) {
        const view = requireTable();
        const analysis = requireTablePatterns();
        const info = analysis.groups[group];
        if (!info) {
          throw new Error(`no pattern group ${group}`);
        }
        if (info.pointer === '') {
          // whole rows or columns: no values to show
          return { type: 'none', count: info.count };
        }
        const { diff, a, b } = view;
        const pairs: ValuePair[] = [];
        for (const index of analysis.members[group] ?? []) {
          const at = view.locate(index + 1);
          if (!at || at.merged < 0 || at.column < 0 || diff.state[at.merged] !== ROW.CHANGED) {
            continue;
          }
          const column = diff.columns[at.column] as TableColumn;
          const scalar = (value: string) => new JsonScalar('string', JSON.stringify(value));
          pairs.push({
            a: scalar(cellOf(a.rows[diff.rowA[at.merged] as number], column.a)),
            b: scalar(cellOf(b.rows[diff.rowB[at.merged] as number], column.b)),
          });
        }
        return summarizeValues(info.kind, pairs);
      },
    },

    tableColumnStats: {
      priority: 'work',
      run() {
        tableStats ??= columnStats(requireTable());
        return tableStats;
      },
    },

    tableMoves: {
      priority: 'work',
      run() {
        const { diff, a, b } = requireTable();
        return tableMoves(diff, a.rows.length, b.rows.length);
      },
    },

    tableHeatmap: {
      priority: 'work',
      run({ buckets }) {
        const heatmap = tableHeatmap(requireTable(), Math.min(Math.max(1, Math.floor(buckets)), MAX_HEATMAP_BUCKETS));
        return withTransfer(heatmap, [heatmap.changed.buffer, heatmap.added.buffer, heatmap.removed.buffer]);
      },
    },

    tableSheet: {
      priority: 'work',
      run({ index }) {
        const sheet = sheets?.[index];
        if (!sheet) {
          throw new Error(`no sheet ${index} in this comparison`);
        }
        showTable(sheet);
        return sheet.summary;
      },
    },

    tableExport: {
      priority: 'work',
      run({ format, names }) {
        if (!table) {
          throw new Error('no table comparison loaded');
        }
        return exportTable(requireTable(), format, names, table.summary.options);
      },
    },

    formatted: {
      priority: 'page',
      run({ side }) {
        const { lines } = requireComparison()[side === 'a' ? 'a' : 'b'];
        if (!(lines instanceof MemoryLines)) {
          throw new Error('large files compared from an index are not reformatted');
        }
        return linesToBlob(lines.array);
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
