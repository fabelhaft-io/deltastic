import { cellOf, type Table } from '../../model/table.ts';
import { normalizer, ROW, type TableColumn, type TableDiff, type TableDiffOptions } from './diff.ts';

/**
 * Suggests a key column when rows were matched by position, but a column identifies them - filled and unique on
 * both sides, at least half of B's values also in A - and pairs disagree on it, or a removed row's value comes back
 * in an added one: rows were inserted, removed or re-sorted, and rows are compared with the wrong partner.
 */

export interface KeyColumnSuggestion {
  column: string;
  /** rows compared with the wrong partner: changed pairs whose keys differ, removed rows whose key was added */
  mismatched: number;
}

/** Names that usually identify a row, best first (compared lower-case, without punctuation). */
const PREFERRED = ['id', 'key', 'uuid', 'guid', 'sku', 'ean', 'gtin', 'isbn', 'code', 'number', 'nr', 'no'];
const MAX_CANDIDATES = 12;
const PRESENCE = 0.9;

function preference(name: string): number {
  const plain = name.toLowerCase().replace(/[^a-z0-9]/g, '');
  const exact = PREFERRED.indexOf(plain);
  if (exact >= 0) {
    return exact;
  }
  // `productId`, `Art.-Nr.`, `order_number`
  const suffix = PREFERRED.findIndex((word) => word.length > 1 && plain.endsWith(word));
  return suffix >= 0 ? PREFERRED.length + suffix : 2 * PREFERRED.length;
}

/** The values of a column if they identify the rows (filled in 90 %, unique), else null. */
function identifying(table: Table, index: number, normalize: (value: string) => string): Set<string> | null {
  const values = new Set<string>();
  let empty = 0;
  for (const row of table.rows) {
    const value = normalize(cellOf(row, index));
    if (value === '') {
      empty++;
      if (empty > table.rows.length * (1 - PRESENCE)) {
        return null;
      }
    } else if (values.has(value)) {
      return null;
    } else {
      values.add(value);
    }
  }
  return values.size > 0 ? values : null;
}

export function suggestKeyColumn(
  diff: TableDiff,
  a: Table,
  b: Table,
  options: TableDiffOptions,
): KeyColumnSuggestion | null {
  const { stats } = diff;
  if (diff.keyColumns.length > 0 || stats.rowsChanged + stats.rowsAdded + stats.rowsRemoved === 0) {
    return null;
  }
  const normalize = normalizer(options);
  const candidates = diff.columns
    .map((column, index) => ({ column, index }))
    .filter(({ column }) => column.state === 'same' && !column.ignored)
    .sort((x, y) => preference(x.column.name) - preference(y.column.name) || x.index - y.index)
    .slice(0, MAX_CANDIDATES);
  for (const { column } of candidates) {
    const mismatched = evidence(diff, a, b, column, normalize);
    if (mismatched > 0) {
      return { column: column.name, mismatched };
    }
  }
  return null;
}

/** How many rows a key column would pair differently; 0 if it doesn't identify the rows. */
function evidence(
  diff: TableDiff,
  a: Table,
  b: Table,
  column: TableColumn,
  normalize: (value: string) => string,
): number {
  const valuesA = identifying(a, column.a, normalize);
  const valuesB = valuesA && identifying(b, column.b, normalize);
  if (!valuesA || !valuesB) {
    return 0;
  }
  let shared = 0;
  for (const value of valuesB) {
    if (valuesA.has(value)) {
      shared++;
    }
  }
  if (shared * 2 < valuesB.size) {
    return 0;
  }
  let mismatched = 0;
  const added = new Set<string>();
  const removed: string[] = [];
  for (let r = 0; r < diff.state.length; r++) {
    const state = diff.state[r];
    if (state === ROW.CHANGED) {
      const x = normalize(cellOf(a.rows[diff.rowA[r] as number], column.a));
      const y = normalize(cellOf(b.rows[diff.rowB[r] as number], column.b));
      if (x !== y) {
        mismatched++;
      }
    } else if (state === ROW.ADDED) {
      added.add(normalize(cellOf(b.rows[diff.rowB[r] as number], column.b)));
    } else if (state === ROW.REMOVED) {
      removed.push(normalize(cellOf(a.rows[diff.rowA[r] as number], column.a)));
    }
  }
  return mismatched + removed.filter((value) => value !== '' && added.has(value)).length;
}
