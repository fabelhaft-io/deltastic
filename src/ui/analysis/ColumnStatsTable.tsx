import type { ColumnSide, ColumnStats } from '../../core/analyze/table.ts';
import { formatNumber } from '../format.ts';

interface ColumnStatsTableProps {
  stats: ColumnStats[];
  /** the column whose changes are listed */
  selected: string | null;
  onSelect: (column: string) => void;
}

const percent = (side: ColumnSide) =>
  side.rows === 0 ? '—' : `${Math.round((side.filled / side.rows) * 100).toLocaleString('en')} %`;
const distinct = (side: ColumnSide) => `${formatNumber(side.distinct)}${side.distinctCapped ? '+' : ''}`;
const range = (side: ColumnSide) =>
  side.min === null ? '' : side.min === side.max ? side.min : `${side.min} to ${side.max}`;

/** One value per side, or "A → B" if they differ; empty for a column missing on one side. */
function pair(column: ColumnStats, of: (side: ColumnSide) => string) {
  if (!column.a.present) {
    return of(column.b);
  }
  if (!column.b.present) {
    return of(column.a);
  }
  const a = of(column.a);
  const b = of(column.b);
  return a === b ? (
    a
  ) : (
    <>
      {a} <span aria-hidden="true">→</span>
      <span className="visually-hidden"> to </span> {b}
    </>
  );
}

/**
 * Per column: fill rate, distinct values, type and range on both sides, and the changed cells; differences show as
 * "A → B". A click on a changed column lists its changes and shows its values.
 */
export function ColumnStatsTable({ stats, selected, onSelect }: ColumnStatsTableProps) {
  return (
    <div className="schema-scroll" role="region" aria-label="Columns" tabIndex={0} data-testid="column-stats">
      <table className="data-table">
        <thead>
          <tr>
            <th scope="col">Column</th>
            <th scope="col" className="number">
              Changed cells
            </th>
            <th scope="col">Type</th>
            <th scope="col" className="number">
              Filled
            </th>
            <th scope="col" className="number">
              Distinct
            </th>
            <th scope="col">Range</th>
          </tr>
        </thead>
        <tbody>
          {stats.map((column) => {
            const state = column.state === 'added' ? 'only-b' : column.state === 'removed' ? 'only-a' : '';
            return (
              <tr key={column.column} className={state} aria-current={column.name === selected ? 'true' : undefined}>
                <th scope="row">
                  {column.changed > 0 ? (
                    <button
                      type="button"
                      className="link path"
                      title={`Show the changes in ${column.name}`}
                      onClick={() => onSelect(column.name)}
                    >
                      {column.name}
                    </button>
                  ) : (
                    <span className="path">{column.name}</span>
                  )}
                  {column.key && <span className="tag"> key</span>}
                  {column.ignored && <span className="tag"> ignored</span>}
                  {state && <span className="tag"> only in {state === 'only-a' ? 'A' : 'B'}</span>}
                </th>
                <td className="number">{column.changed === 0 ? '' : formatNumber(column.changed)}</td>
                <td>{pair(column, (side) => side.type)}</td>
                <td className="number">{pair(column, percent)}</td>
                <td className="number">{pair(column, distinct)}</td>
                <td>{pair(column, range)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
