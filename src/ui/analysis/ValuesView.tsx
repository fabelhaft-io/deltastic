import { useState } from 'react';
import type { PatternGroup } from '../../core/analyze/patterns.ts';
import type { ValueSummary } from '../../core/analyze/values.ts';
import { formatNumber } from '../format.ts';
import { SIGNS } from '../tree/kinds.ts';
import { FlowChart } from './FlowChart.tsx';
import { HistogramChart } from './HistogramChart.tsx';
import { ScatterChart } from './ScatterChart.tsx';
import { useLoad } from './useLoad.ts';

interface ValuesViewProps {
  /** the pattern group shown; null: a hint to choose one */
  group: PatternGroup | null;
  load: (group: number) => Promise<ValueSummary>;
  /** comparisons have their own key per result, so the group id alone identifies the request */
  scope: string;
}

/** What the values of one pattern group look like as a whole: differences, old against new, flows, frequencies. */
export function ValuesView({ group, load, scope }: ValuesViewProps) {
  const loaded = useLoad(group ? `${scope} ${group.id}` : null, () => load((group as PatternGroup).id));
  if (!group) {
    return <p className="hint">Choose a pattern above to see what its values look like.</p>;
  }
  if (loaded.state === 'error') {
    return <p className="error">{loaded.message}</p>;
  }
  return (
    <div className="values-view" data-testid="values-view">
      <p className="values-title">
        <span className={`kind ${group.kind}`}>
          {SIGNS[group.kind]} {group.kind}
        </span>{' '}
        <code>{group.display}</code> · {formatNumber(group.count)} {group.count === 1 ? 'change' : 'changes'}
      </p>
      {loaded.state === 'loading' ? <p className="hint">Loading…</p> : <Summary summary={loaded.data} />}
    </div>
  );
}

function Summary({ summary }: { summary: ValueSummary }) {
  const [relative, setRelative] = useState(false);
  switch (summary.type) {
    case 'numbers': {
      const shown = relative && summary.percent ? summary.percent : summary.difference;
      return (
        <>
          <div className="chart-toolbar" role="group" aria-label="Differences as">
            <span>Differences (new − old):</span>
            <button type="button" className="chip" aria-pressed={!relative} onClick={() => setRelative(false)}>
              Absolute
            </button>
            <button
              type="button"
              className="chip"
              aria-pressed={relative}
              disabled={!summary.percent}
              title={summary.percent ? undefined : 'Too few old values other than 0'}
              onClick={() => setRelative(true)}
            >
              Percent
            </button>
            {summary.numeric < summary.count && (
              <span className="note">
                {formatNumber(summary.count - summary.numeric)} of {formatNumber(summary.count)} aren’t numbers on both
                sides
              </span>
            )}
          </div>
          <div className="chart-pair">
            <HistogramChart histogram={shown} unit={relative && summary.percent ? '%' : ''} label="changes" />
            <ScatterChart points={summary.points} sampled={summary.sampled} />
          </div>
        </>
      );
    }
    case 'flows':
      return <FlowChart flows={summary.flows} other={summary.other} />;
    case 'distribution':
      return <HistogramChart histogram={summary.histogram} unit="" label="values" />;
    case 'frequent':
      return <FrequentValues values={summary.values} other={summary.other} />;
    case 'none':
      return <p className="hint">These changes have no single values to show (whole objects, rows or moves).</p>;
  }
}

/** The most frequent added / removed values as bars. */
function FrequentValues({ values, other }: { values: Array<{ value: string; count: number }>; other: number }) {
  const highest = Math.max(1, ...values.map((value) => value.count));
  return (
    <>
      <ul className="value-bars" aria-label="Most frequent values">
        {values.map(({ value, count }) => (
          <li key={value}>
            <span className="value" title={value}>
              {value}
            </span>
            <span className="bar" style={{ width: `${(count / highest) * 100}%` }} aria-hidden="true" />
            <span className="count">{formatNumber(count)}</span>
          </li>
        ))}
      </ul>
      {other > 0 && <p className="hint">{formatNumber(other)} more with other values.</p>}
    </>
  );
}
