import { useState, type ReactNode } from 'react';
import type { PatternGroup } from '../../core/analyze/patterns.ts';
import type { SchemaSummary } from '../../core/analyze/schema.ts';
import type { WorkerClient } from '../../worker/client.ts';
import type { DeltasticRequests } from '../../worker/protocol.ts';
import { AnalysisPanel, type AnalysisTab } from './AnalysisPanel.tsx';
import { Icicle } from './Icicle.tsx';
import { MovesChart } from './MovesChart.tsx';
import { SchemaDiffTable } from './SchemaDiffTable.tsx';
import { useLoad, type Loaded } from './useLoad.ts';
import { ValuesView } from './ValuesView.tsx';

export type TreeTab = 'values' | 'structure' | 'schema' | 'moves';

interface TreeAnalysisProps {
  client: WorkerClient<DeltasticRequests>;
  tab: TreeTab;
  onTab: (tab: TreeTab) => void;
  /** the pattern group chosen above: its values, its moves */
  group: PatternGroup | null;
  /** the highlighted path: of the chosen group or path */
  path: string | null;
  onSelectPath: (pointer: string) => void;
  /** moved changes: the Moves tab is shown */
  moved: number;
}

/** The views of a structural comparison: values of a pattern, the structure (icicle), the schema diff, moves. */
export function TreeAnalysis({ client, tab, onTab, group, path, onSelectPath, moved }: TreeAnalysisProps) {
  // loaded once, when a tab first needs it (the worker keeps it too)
  const [schemaWanted, setSchemaWanted] = useState(false);
  if (!schemaWanted && (tab === 'structure' || tab === 'schema')) {
    setSchemaWanted(true);
  }
  const schema = useLoad(schemaWanted ? 'schema' : null, () => client.request('treeSchema', {}));
  const movesGroup = group?.kind === 'moved' ? group.id : null;
  const tabs: Array<AnalysisTab<TreeTab>> = [
    {
      id: 'values',
      label: 'Values',
      render: () => (
        <ValuesView group={group} load={(id) => client.request('treeValues', { group: id })} scope="tree" />
      ),
    },
    {
      id: 'structure',
      label: 'Structure',
      render: () => withSchema(schema, ({ nodes }) => <Icicle nodes={nodes} selected={path} onSelect={onSelectPath} />),
    },
    {
      id: 'schema',
      label: 'Schema',
      render: () =>
        withSchema(schema, ({ nodes, truncated }) => (
          <SchemaDiffTable nodes={nodes} truncated={truncated} selected={path} onSelect={onSelectPath} />
        )),
    },
  ];
  if (moved > 0) {
    tabs.push({
      id: 'moves',
      label: 'Moves',
      render: () => <TreeMoves client={client} group={movesGroup} />,
    });
  }
  return <AnalysisPanel tabs={tabs} current={tab} onSelect={onTab} />;
}

function withSchema(schema: Loaded<SchemaSummary>, render: (summary: SchemaSummary) => ReactNode) {
  if (schema.state === 'error') {
    return <p className="error">{schema.message}</p>;
  }
  return schema.state === 'loading' ? <p className="hint">Loading…</p> : render(schema.data);
}

function TreeMoves({ client, group }: { client: WorkerClient<DeltasticRequests>; group: number | null }) {
  const moves = useLoad(`moves ${group}`, () => client.request('treeMoves', { group }));
  if (moves.state === 'error') {
    return <p className="error">{moves.message}</p>;
  }
  if (moves.state === 'loading') {
    return <p className="hint">Loading…</p>;
  }
  return moves.data ? <MovesChart moves={moves.data} /> : <p className="hint">Nothing moved.</p>;
}
