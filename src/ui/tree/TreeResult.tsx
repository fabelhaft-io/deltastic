import { BytesCheck } from '../BytesCheck.tsx';
import { useState } from 'react';
import type { KeySuggestion } from '../../core/analyze/keys.ts';
import type { ChangeSelection, PatternGroup } from '../../core/analyze/patterns.ts';
import { isUnder } from '../../core/analyze/schema.ts';
import type { TreeFormat, TreeSideInfo, TreeSummary } from '../../core/diff/tree/compare.ts';
import type { TreeExportFormat } from '../../core/diff/tree/export.ts';
import type { WorkerClient } from '../../worker/client.ts';
import type { DeltasticRequests } from '../../worker/protocol.ts';
import { TreeAnalysis, type TreeTab } from '../analysis/TreeAnalysis.tsx';
import { saveBlob } from '../download.ts';
import { formatBytes, formatNumber } from '../format.ts';
import { messageOf } from '../text/requests.ts';
import { TreeChangesList } from './TreeChangesList.tsx';
import { SIGNS } from './kinds.ts';
import { TreeDiffView } from './TreeDiffView.tsx';
import { TreePatterns } from './TreePatterns.tsx';
import { useChangeKeys } from '../useChangeKeys.ts';

interface TreeResultProps {
  client: WorkerClient<DeltasticRequests>;
  summary: TreeSummary;
  names: { a: string; b: string };
  /** whether the files are the same byte for byte */
  identicalBytes: boolean;
  /** adds a "match by key" rule for an array and compares again */
  onMatchByKey: (suggestion: KeySuggestion) => void;
}

/** A structural comparison: summary, the tree collapsed to the changes, and the change list - linked. */
export function TreeResult({ client, summary, names, identicalBytes, onMatchByKey }: TreeResultProps) {
  const [current, setCurrent] = useState<number | null>(null);
  const { stats, changes } = summary;
  const [exportError, setExportError] = useState<string | null>(null);
  // the pattern group chosen (its values), the path chosen in the structure views (the patterns below it), and what
  // the change list shows: one of them
  const [group, setGroup] = useState<PatternGroup | null>(null);
  const [path, setPath] = useState<{ pointer: string; display: string } | null>(null);
  const [selection, setSelection] = useState<ChangeSelection | null>(null);
  const [tab, setTab] = useState<TreeTab>('structure');
  const showFirst = (chosen: ChangeSelection) => {
    setSelection(chosen);
    client
      .request('treeChanges', { from: 0, count: 1, filter: 'all', group: chosen.id })
      .then(({ entries }) => setCurrent(entries[0]?.number ?? null))
      .catch((reason: unknown) => setExportError(messageOf(reason)));
  };
  // a pattern group: list its changes, show the first one in the tree and its values
  const selectGroup = (chosen: PatternGroup) => {
    setGroup(chosen);
    setTab('values');
    showFirst(chosen);
  };
  // a path: list the changes at and below it, and only its patterns
  const selectPath = (pointer: string) => {
    client
      .request('treeSelect', { pointer })
      .then((chosen) => {
        setGroup(null);
        setPath(pointer === '' ? null : { pointer, display: chosen.display });
        showFirst(chosen);
      })
      .catch((reason: unknown) => setExportError(messageOf(reason)));
  };
  const clearSelection = () => {
    setSelection(null);
    setGroup(null);
    setPath(null);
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
  useChangeKeys(step);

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
        <BytesCheck identical={identicalBytes} />
        <p className="reformat-notice hint">{structureHint(summary)}</p>
        {summary.suggestions.map((suggestion) => (
          <div className="reformat-notice" role="note" key={suggestion.path} data-testid="key-suggestion">
            <p>
              <code>{suggestion.display}</code>: elements are compared by position, but{' '}
              {formatNumber(suggestion.mismatched)} {suggestion.mismatched === 1 ? 'is' : 'are'} compared with an
              element of a different <code>{suggestion.key}</code>, or removed and added again - probably elements were
              inserted, removed or re-ordered.{' '}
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
          <TreePatterns
            load={(limit) => client.request('treePatterns', { limit })}
            note="changes at the same path in every element, and what they have in common"
            selected={group}
            onSelect={selectGroup}
            filter={
              path === null
                ? null
                : { label: path.display, visible: (candidate) => isUnder(candidate.pointer, path.pointer) }
            }
          />
          <TreeAnalysis
            client={client}
            tab={tab}
            onTab={setTab}
            group={group}
            path={group?.pointer ?? path?.pointer ?? null}
            onSelectPath={selectPath}
            moved={stats.moved}
          />
          <div className="diff-toolbar">
            <span className="downloads" data-testid="tree-export">
              Export:{' '}
              <button type="button" className="link" onClick={() => download('json')}>
                JSON
              </button>{' '}
              ·{' '}
              <button type="button" className="link" onClick={() => download('csv')}>
                CSV
              </button>
              {summary.style === 'json' && (
                <>
                  {' '}
                  ·{' '}
                  <button
                    type="button"
                    className="link"
                    title="RFC 6902: the operations that turn A into B"
                    onClick={() => download('patch')}
                  >
                    JSON Patch
                  </button>
                  {(['a', 'b'] as const).map((side) => (
                    <span key={side}>
                      {' '}
                      ·{' '}
                      <button
                        type="button"
                        className="link"
                        title={`${side.toUpperCase()} with only what changed: every array element with a change inside, complete, as it is in ${side.toUpperCase()}`}
                        onClick={() => download(side === 'a' ? 'changed-a' : 'changed-b')}
                      >
                        Changed {side.toUpperCase()}
                      </button>
                    </span>
                  ))}
                </>
              )}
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
            group={selection}
            onClearGroup={clearSelection}
          />
        </>
      )}
    </section>
  );
}

const FORMAT_LABELS: Record<TreeFormat, string> = { json: 'JSON', json5: 'JSON5', xml: 'XML' };

/** What the structural comparison leaves out, and how arrays / repeated elements are matched. */
function structureHint(summary: TreeSummary): string {
  const { options, style } = summary;
  const ignored =
    style === 'xml'
      ? 'attribute order, the order of differently named elements, indentation and comments'
      : 'key order, formatting and number notation';
  const items = style === 'xml' ? 'Repeated elements' : 'Arrays';
  const order = options.ignoreOrder
    ? ` ${items} are compared regardless of their order.`
    : options.arrays.length === 0
      ? ` ${items} are compared by position.`
      : '';
  const namespaces = style === 'xml' && summary.xmlNamespaces === 'strip' ? ' Namespace prefixes are stripped.' : '';
  return `Compared by structure: ${ignored} don't count.${order}${namespaces}`;
}

const EXPORT_NAMES: Record<TreeExportFormat, string> = {
  json: 'changes.json',
  csv: 'changes.csv',
  patch: 'patch.json',
  'changed-a': 'changed-elements-a.json',
  'changed-b': 'changed-elements-b.json',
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
        <span className="name">{name}</span> · {FORMAT_LABELS[info.format]} · {formatBytes(info.sizeBytes)} ·{' '}
        {formatNumber(info.nodes)} {info.nodes === 1 ? 'value' : 'values'}
      </dd>
    </>
  );
}
