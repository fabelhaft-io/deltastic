import { useState } from 'react';
import type { SchemaNode, SchemaSide, ValueType } from '../../core/analyze/schema.ts';
import { formatNumber } from '../format.ts';

/** Rows rendered before "Show all". */
const FIRST_ROWS = 300;

interface SchemaDiffTableProps {
  nodes: SchemaNode[];
  truncated: boolean;
  selected: string | null;
  onSelect: (pointer: string) => void;
}

function types(side: SchemaSide): string {
  const entries = Object.entries(side.types) as Array<[ValueType, number]>;
  if (entries.length === 0) {
    return '—';
  }
  if (entries.length === 1) {
    return (entries[0] as [ValueType, number])[0];
  }
  return entries
    .sort((x, y) => y[1] - x[1])
    .map(([type, n]) => `${type} ${formatNumber(n)}`)
    .join(', ');
}

function lengths(side: SchemaSide): string {
  if (!side.lengths) {
    return '';
  }
  const { min, max } = side.lengths;
  return min === max ? `[${formatNumber(min)}]` : `[${formatNumber(min)}–${formatNumber(max)}]`;
}

/** A path that differs: changes at or below it, only on one side, or other types. */
function differs(node: SchemaNode): boolean {
  return node.changes > 0 || node.a.count === 0 || node.b.count === 0 || types(node.a) !== types(node.b);
}

/**
 * Every path of both files side by side: how often it occurs, with which types, arrays with their lengths, and the
 * changes at or below it. A path only in one file, or with other types, is marked; a click lists its changes.
 */
export function SchemaDiffTable({ nodes, truncated, selected, onSelect }: SchemaDiffTableProps) {
  const [onlyDifferences, setOnlyDifferences] = useState(true);
  const [showAll, setShowAll] = useState(false);
  const listed = onlyDifferences ? nodes.filter(differs) : nodes;
  const shown = showAll ? listed : listed.slice(0, FIRST_ROWS);
  return (
    <div className="schema-diff" data-testid="schema-diff">
      <div className="chart-toolbar">
        <label>
          <input
            type="checkbox"
            checked={onlyDifferences}
            onChange={(event) => setOnlyDifferences(event.target.checked)}
          />{' '}
          Only paths that differ
        </label>
        <span className="note">
          {formatNumber(listed.length)} of {formatNumber(nodes.length)} paths
          {truncated && ' (the deepest paths are left out)'}
        </span>
      </div>
      <div className="schema-scroll" role="region" aria-label="Paths" tabIndex={0}>
        <table className="data-table">
          <thead>
            <tr>
              <th scope="col">Path</th>
              <th scope="col" className="number">
                Values A
              </th>
              <th scope="col" className="number">
                Values B
              </th>
              <th scope="col">Type A</th>
              <th scope="col">Type B</th>
              <th scope="col" className="number">
                Changes
              </th>
            </tr>
          </thead>
          <tbody>
            {shown.map((node) => {
              const onlyIn = node.a.count === 0 ? 'only-b' : node.b.count === 0 ? 'only-a' : '';
              const typeChanged = !onlyIn && types(node.a) !== types(node.b);
              return (
                <tr key={node.pointer} className={onlyIn} aria-current={node.pointer === selected ? 'true' : undefined}>
                  <th scope="row" style={{ paddingLeft: `${0.5 + node.depth}ch` }}>
                    <button
                      type="button"
                      className="link path"
                      title={`List the changes at and below ${node.display}`}
                      onClick={() => onSelect(node.pointer)}
                    >
                      {node.label}
                    </button>
                    {node.map && <span className="tag"> map</span>}
                    {onlyIn && <span className="tag"> only in {onlyIn === 'only-a' ? 'A' : 'B'}</span>}
                  </th>
                  <td className="number">
                    {formatNumber(node.a.count)} {lengths(node.a)}
                  </td>
                  <td className="number">
                    {formatNumber(node.b.count)} {lengths(node.b)}
                  </td>
                  <td className={typeChanged ? 'type-changed' : undefined}>{types(node.a)}</td>
                  <td className={typeChanged ? 'type-changed' : undefined}>{types(node.b)}</td>
                  <td className="number">{node.changes === 0 ? '' : formatNumber(node.changes)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {listed.length > FIRST_ROWS && (
        <button type="button" className="link" onClick={() => setShowAll((all) => !all)}>
          {showAll ? 'Show fewer' : `Show all ${formatNumber(listed.length)} paths`}
        </button>
      )}
    </div>
  );
}
