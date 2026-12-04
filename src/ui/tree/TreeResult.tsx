import { useState } from 'react';
import type { KeySuggestion } from '../../core/analyze/keys.ts';
import type { PatternGroup } from '../../core/analyze/patterns.ts';
import type { TreeSideInfo, TreeSummary } from '../../core/diff/tree/compare.ts';
import type { TreeExportFormat } from '../../core/diff/tree/export.ts';
import type { WorkerClient } from '../../worker/client.ts';
import type { DeltasticRequests } from '../../worker/protocol.ts';
import { saveBlob } from '../download.ts';
import { formatBytes, formatNumber } from '../format.ts';
import { messageOf } from '../text/requests.ts';
import { TreeChangesList } from './TreeChangesList.tsx';
import { SIGNS } from './kinds.ts';
import { TreeDiffView } from './TreeDiffView.tsx';
import { TreePatterns } from './TreePatterns.tsx';

interface TreeResultProps {
  client: WorkerClient<DeltasticRequests>;
  summary: TreeSummary;
  names: { a: string; b: string };
  /** adds a "match by key" rule for an array and compares again */
  onMatchByKey: (suggestion: KeySuggestion) => void;
}

/** A structural comparison: summary, the tree collapsed to the changes, and the change list - linked. */
export function TreeResult({ client, summary, names, onMatchByKey }: TreeResultProps) {
  const [current, setCurrent] = useState<number | null>(null);
  const { stats, changes } = summary;
  const [exportError, setExportError] = useState<string | null>(null);
  const [group, setGroup] = useState<PatternGroup | null>(null);
  // a pattern group: list its changes and show the first one in the tree
  const selectGroup = (chosen: PatternGroup) => {
    setGroup(chosen);
    client
      .request('treeChanges', { from: 0, count: 1, filter: 'all', group: chosen.id })
      .then(({ entries }) => setCurrent(entries[0]?.number ?? null))
      .catch((reason: unknown) => setExportError(messageOf(reason)));
  };
  const download = (format: TreeExportFormat) => {
    setExportError(null);
    client
      .request('treeExport', { format, names })
      .then((blob) => saveBlob(blob, EXPORT_NAMES[format]))
      .catch((reason: unknown) => setExportError(messageOf(reason)));
  };
  const step = (direction: 1 | -1) =>
    setCurrent((at) => {
      if (changes === 0) {
        return null;
      }
      if (at === null) {
        return direction === 1 ? 1 : changes;
      }
      return Math.min(changes, Math.max(1, at + direction));
    });

  return (
    <section className="text-result tree-result" aria-label="Result">
      <div className="summary" data-testid="summary">
        <p className="stats">
          {changes === 0 ? (
            <span className="identical">No differences in the data{optionsNote(summary)}.</span>
          ) : (
            <>
              <span className="stat modified">
                {SIGNS.changed}
                {formatNumber(stats.changed)} changed
              </span>
              <span className="stat added">
                {SIGNS.added}
                {formatNumber(stats.added)} added
              </span>
              <span className="stat removed">
                {SIGNS.removed}
                {formatNumber(stats.removed)} removed
              </span>
              {stats.moved > 0 && (
                <span className="stat">
                  {SIGNS.moved}
                  {formatNumber(stats.moved)} moved
                </span>
              )}
            </>
          )}
        </p>
        <dl className="sides">
          <Side label="A" name={names.a} info={summary.a} />
          <Side label="B" name={names.b} info={summary.b} />
        </dl>
        <p className="reformat-notice hint">
          Compared by structure: key order, formatting and number notation don&apos;t count.
          {summary.options.arrays.length === 0 ? ' Arrays are compared by position.' : ''}
        </p>
        {summary.suggestions.map((suggestion) => (
          <div className="reformat-notice" role="note" key={suggestion.path} data-testid="key-suggestion">
            <p>
              <code>{suggestion.display}</code>: elements are compared by position, but{' '}
              {formatNumber(suggestion.mismatched)} of the pairs have different <code>{suggestion.key}</code> values -
              probably elements were inserted or removed, and the rest is compared with its neighbours.{' '}
              <button type="button" className="link" onClick={() => onMatchByKey(suggestion)}>
                Match by {suggestion.key}
              </button>
            </p>
          </div>
        ))}
        {!summary.exact && (
          <ul className="notices">
            <li>
              Some arrays differ too much to be aligned element by element; their elements are paired by position.
            </li>
          </ul>
        )}
      </div>

      {changes > 0 && (
        <>
          <TreePatterns client={client} selected={group} onSelect={selectGroup} />
          <div className="diff-toolbar">
            <span className="downloads" data-testid="tree-export">
              Export:{' '}
              <button type="button" className="link" onClick={() => download('json')}>
                JSON
              </button>{' '}
              ·{' '}
              <button type="button" className="link" onClick={() => download('csv')}>
                CSV
              </button>{' '}
              ·{' '}
              <button
                type="button"
                className="link"
                title="RFC 6902: the operations that turn A into B"
                onClick={() => download('patch')}
              >
                JSON Patch
              </button>
            </span>
            <div className="navigation">
              <button type="button" aria-label="Previous change" onClick={() => step(-1)}>
                ↑ Previous
              </button>
              <span className="position" data-testid="change-position">
                {current === null
                  ? `${formatNumber(changes)} ${changes === 1 ? 'change' : 'changes'}`
                  : `Change ${formatNumber(current)} of ${formatNumber(changes)}`}
              </span>
              <button type="button" aria-label="Next change" onClick={() => step(1)}>
                ↓ Next
              </button>
            </div>
          </div>
          {exportError && <p className="error">{exportError}</p>}
          <TreeDiffView client={client} current={current} onSelect={setCurrent} />
          <TreeChangesList
            client={client}
            count={changes}
            current={current}
            onSelect={setCurrent}
            group={group}
            onClearGroup={() => setGroup(null)}
          />
        </>
      )}
    </section>
  );
}

const EXPORT_NAMES: Record<TreeExportFormat, string> = {
  json: 'changes.json',
  csv: 'changes.csv',
  patch: 'patch.json',
};

function optionsNote(summary: TreeSummary): string {
  const { options } = summary;
  return options.ignorePaths.length > 0 || options.ignoreKeyCase || options.emptyIsMissing
    ? ' (with the current options)'
    : '';
}

function Side({ label, name, info }: { label: string; name: string; info: TreeSideInfo }) {
  return (
    <>
      <dt>{label}</dt>
      <dd>
        <span className="name">{name}</span> · {info.format === 'json5' ? 'JSON5' : 'JSON'} ·{' '}
        {formatBytes(info.sizeBytes)} · {formatNumber(info.nodes)} values
      </dd>
    </>
  );
}
