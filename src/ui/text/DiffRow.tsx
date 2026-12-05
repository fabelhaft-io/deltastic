import { memo } from 'react';
import type { Row, RowLine, ViewMode } from '../../core/diff/text/layout.ts';
import { formatNumber } from '../format.ts';
import { pieces, type SearchTerm } from './highlight.ts';

/** Which text cell of a row holds the current search hit. */
export type HitCell = 'a' | 'b' | 'both' | null;

interface DiffRowProps {
  index: number;
  /** undefined while the row is being fetched */
  row: Row | undefined;
  mode: ViewMode;
  cursor: boolean;
  search: SearchTerm | null;
  currentHit: HitCell;
  onActivate: (index: number, row: Row) => void;
}

/** One row of the diff: a pair of lines (side by side), one line (unified) or a fold of unchanged lines. */
export const DiffRow = memo(function DiffRow({
  index,
  row,
  mode,
  cursor,
  search,
  currentHit,
  onActivate,
}: DiffRowProps) {
  if (!row) {
    return <div className="row placeholder" />;
  }
  const cursorClass = cursor ? ' cursor' : '';
  if (row.type === 'fold') {
    return (
      <button
        type="button"
        className={`row fold${cursorClass}`}
        tabIndex={-1}
        data-row={index}
        onClick={() => onActivate(index, row)}
      >
        ⋯ {formatNumber(row.hidden)} unchanged {row.hidden === 1 ? 'line' : 'lines'} - show
      </button>
    );
  }

  const className = `row line ${row.kind}${cursorClass}`;
  const hitA = currentHit === 'a' || currentHit === 'both';
  const hitB = currentHit === 'b' || currentHit === 'both';
  const activate = () => onActivate(index, row);

  if (mode === 'split') {
    const changedA = row.kind === 'delete' || row.kind === 'replace';
    const changedB = row.kind === 'insert' || row.kind === 'replace';
    return (
      <div className={className} data-row={index} onClick={activate}>
        <span className="number">{row.a ? row.a.index + 1 : ''}</span>
        <span className={`sign side-a${row.a && changedA ? ' changed' : ''}`}>{row.a && changedA ? '−' : ''}</span>
        <LineText
          line={row.a}
          search={search}
          className={`text side-a${changedA ? ' changed' : ''}${row.a ? '' : ' empty'}${hitA ? ' current-hit' : ''}`}
        />
        <span className="number">{row.b ? row.b.index + 1 : ''}</span>
        <span className={`sign side-b${row.b && changedB ? ' changed' : ''}`}>{row.b && changedB ? '+' : ''}</span>
        <LineText
          line={row.b}
          search={search}
          className={`text side-b${changedB ? ' changed' : ''}${row.b ? '' : ' empty'}${hitB ? ' current-hit' : ''}`}
        />
      </div>
    );
  }

  // unified: equal rows show both line numbers, changed rows one side
  const side = row.kind === 'equal' ? 'equal' : row.a ? 'a' : 'b';
  const changed = side === 'equal' ? '' : ' changed';
  return (
    <div className={className} data-row={index} onClick={activate}>
      <span className="number">{row.a ? row.a.index + 1 : ''}</span>
      <span className="number">{row.b ? row.b.index + 1 : ''}</span>
      <span className={`sign side-${side}${changed}`}>{side === 'a' ? '−' : side === 'b' ? '+' : ''}</span>
      <LineText
        line={row.kind === 'equal' ? row.a : (row.a ?? row.b)}
        search={search}
        className={`text side-${side}${changed}${currentHit ? ' current-hit' : ''}`}
      />
    </div>
  );
});

/** The text cell: its `.content` is shifted by the horizontal scroll position (`--scroll-x`, see TextDiffView). */
function LineText({ line, search, className }: { line: RowLine | null; search: SearchTerm | null; className: string }) {
  if (!line) {
    return <span className={className} />;
  }
  return (
    <span className={className}>
      <span className="content">
        {pieces(line.parts ?? line.text, search).map((piece, i) => {
          const classes = `${piece.changed ? 'word' : ''}${piece.hit ? ' hit' : ''}`.trim();
          return classes ? (
            <mark key={i} className={classes}>
              {piece.text}
            </mark>
          ) : (
            <span key={i}>{piece.text}</span>
          );
        })}
        {line.cut > 0 && (
          <span className="cut">
            {line.partial
              ? ` … about +${formatNumber(line.cut)} characters (Enter: more of the line)`
              : ` … +${formatNumber(line.cut)} characters (Enter: full line)`}
          </span>
        )}
      </span>
    </span>
  );
}
