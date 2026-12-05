import { ROW, type TableColumn } from '../diff/table/diff.ts';
import type { TableView } from '../diff/table/view.ts';
import { cellOf } from '../model/table.ts';
import { JsonScalar } from '../model/tree.ts';
import { describe, detectFindings, type PatternAnalysis, type PatternGroup, type ValuePair } from './patterns.ts';

/**
 * Aggregates of a table diff for the views: change patterns per column (with the same detectors as trees: "all
 * +5.0 %", "EUR → USD") and the cell heatmap.
 */

const asString = (value: string) => new JsonScalar('string', JSON.stringify(value));

/**
 * Groups: the changed cells of each column, the added and the removed rows, the added and the removed columns -
 * largest first. `pointer` is the column name (empty for rows / columns as a whole).
 */
export function analyzeTablePatterns(view: TableView): PatternAnalysis {
  const { diff, a, b } = view;
  const cells = new Map<number, { members: number[]; pairs: ValuePair[] }>();
  const rows = { added: [] as number[], removed: [] as number[] };
  const columns = { added: [] as number[], removed: [] as number[] };
  view.eachChange((number, merged, column) => {
    const index = number - 1;
    if (merged < 0) {
      columns[(diff.columns[column] as TableColumn).state === 'added' ? 'added' : 'removed'].push(index);
    } else if (column < 0) {
      rows[diff.state[merged] === ROW.ADDED ? 'added' : 'removed'].push(index);
    } else {
      const entry = cells.get(column) ?? { members: [], pairs: [] };
      const info = diff.columns[column] as TableColumn;
      entry.members.push(index);
      entry.pairs.push({
        a: asString(cellOf(a.rows[diff.rowA[merged] as number], info.a)),
        b: asString(cellOf(b.rows[diff.rowB[merged] as number], info.b)),
      });
      cells.set(column, entry);
    }
  });

  const groups: Array<Omit<PatternGroup, 'id'> & { members: number[] }> = [];
  for (const [column, { members, pairs }] of cells) {
    const name = (diff.columns[column] as TableColumn).name;
    const findings = detectFindings('changed', pairs);
    groups.push({
      kind: 'changed',
      pointer: name,
      display: name,
      count: members.length,
      findings,
      summary: describe('changed', members.length, findings),
      members,
    });
  }
  const whole = (kind: 'added' | 'removed', display: string, members: number[]) => {
    if (members.length > 0) {
      groups.push({
        kind,
        pointer: '',
        display,
        count: members.length,
        findings: [],
        summary: describe(kind, members.length, []),
        members,
      });
    }
  };
  whole('added', 'rows', rows.added);
  whole('removed', 'rows', rows.removed);
  whole('added', 'columns', columns.added);
  whole('removed', 'columns', columns.removed);
  groups.sort((x, y) => y.count - x.count);
  return {
    groups: groups.map(({ kind, pointer, display, count, findings, summary }, id) => ({
      id,
      kind,
      pointer,
      display,
      count,
      findings,
      summary,
    })),
    members: groups.map((group) => group.members),
  };
}

export interface TableHeatmap {
  /** row buckets (each covers `rowsPerBucket` merged rows, the last one fewer) */
  buckets: number;
  rowsPerBucket: number;
  /** merged columns */
  columns: number;
  /** changed cells per bucket and column, row-major: `changed[bucket * columns + column]` */
  changed: Uint32Array;
  /** added / removed rows per bucket */
  added: Uint32Array;
  removed: Uint32Array;
}

/** The changes per region of the table: merged rows in at most `maxBuckets` buckets × all columns. */
export function tableHeatmap(view: TableView, maxBuckets: number): TableHeatmap {
  const { diff } = view;
  const rows = diff.state.length;
  const columns = diff.columns.length;
  const rowsPerBucket = Math.max(1, Math.ceil(rows / Math.max(1, maxBuckets)));
  const buckets = Math.ceil(rows / rowsPerBucket);
  const changed = new Uint32Array(buckets * columns);
  const added = new Uint32Array(buckets);
  const removed = new Uint32Array(buckets);
  const { state, cellStart, cellColumns } = diff;
  for (let r = 0; r < rows; r++) {
    const bucket = Math.floor(r / rowsPerBucket);
    if (state[r] === ROW.ADDED) {
      added[bucket] = (added[bucket] as number) + 1;
    } else if (state[r] === ROW.REMOVED) {
      removed[bucket] = (removed[bucket] as number) + 1;
    } else if (state[r] === ROW.CHANGED) {
      for (let c = cellStart[r] as number; c < (cellStart[r + 1] as number); c++) {
        const at = bucket * columns + (cellColumns[c] as number);
        changed[at] = (changed[at] as number) + 1;
      }
    }
  }
  return { buckets, rowsPerBucket, columns, changed, added, removed };
}
