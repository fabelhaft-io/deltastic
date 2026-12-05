import type { PatternGroup } from '../../core/analyze/patterns.ts';
import type { WorkerClient } from '../../worker/client.ts';
import type { DeltasticRequests } from '../../worker/protocol.ts';
import { AnalysisPanel, type AnalysisTab } from './AnalysisPanel.tsx';
import { ColumnStatsTable } from './ColumnStatsTable.tsx';
import { MovesChart } from './MovesChart.tsx';
import { useLoad } from './useLoad.ts';
import { ValuesView } from './ValuesView.tsx';

export type TableTab = 'values' | 'columns' | 'moves';

interface TableAnalysisProps {
  client: WorkerClient<DeltasticRequests>;
  tab: TableTab;
  onTab: (tab: TableTab) => void;
  /** the pattern group chosen (a column's changes) */
  group: PatternGroup | null;
  onSelectColumn: (column: string) => void;
  /** rows matched by key: the Moves tab is shown */
  byKey: boolean;
}

/** The views of a table comparison: values of a pattern, statistics per column, rows in another order. */
export function TableAnalysis({ client, tab, onTab, group, onSelectColumn, byKey }: TableAnalysisProps) {
  const tabs: Array<AnalysisTab<TableTab>> = [
    {
      id: 'values',
      label: 'Values',
      render: () => (
        <ValuesView group={group} load={(id) => client.request('tableValues', { group: id })} scope="table" />
      ),
    },
    {
      id: 'columns',
      label: 'Columns',
      render: () => <Columns client={client} selected={group?.pointer || null} onSelect={onSelectColumn} />,
    },
  ];
  if (byKey) {
    tabs.push({ id: 'moves', label: 'Moves', render: () => <TableMoves client={client} /> });
  }
  return <AnalysisPanel tabs={tabs} current={tab} onSelect={onTab} />;
}

function Columns({
  client,
  selected,
  onSelect,
}: {
  client: WorkerClient<DeltasticRequests>;
  selected: string | null;
  onSelect: (column: string) => void;
}) {
  const stats = useLoad('columns', () => client.request('tableColumnStats', {}));
  if (stats.state === 'error') {
    return <p className="error">{stats.message}</p>;
  }
  return stats.state === 'loading' ? (
    <p className="hint">Loading…</p>
  ) : (
    <ColumnStatsTable stats={stats.data} selected={selected} onSelect={onSelect} />
  );
}

function TableMoves({ client }: { client: WorkerClient<DeltasticRequests> }) {
  const moves = useLoad('moves', () => client.request('tableMoves', {}));
  if (moves.state === 'error') {
    return <p className="error">{moves.message}</p>;
  }
  if (moves.state === 'loading') {
    return <p className="hint">Loading…</p>;
  }
  return moves.data ? (
    <MovesChart moves={moves.data} />
  ) : (
    <p className="hint">All rows in both tables are in the same order.</p>
  );
}
