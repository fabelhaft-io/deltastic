import { BytesCheck } from '../BytesCheck.tsx';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { PatternGroup } from '../../core/analyze/patterns.ts';
import type { SheetInfo, TableSideInfo, TableSummary } from '../../core/diff/table/compare.ts';
import type { TableExportFormat } from '../../core/diff/table/export.ts';
import type { TableColumnInfo } from '../../core/diff/table/view.ts';
import type { WorkerClient } from '../../worker/client.ts';
import type { DeltasticRequests } from '../../worker/protocol.ts';
import { TableAnalysis, type TableTab } from '../analysis/TableAnalysis.tsx';
import { saveBlob } from '../download.ts';
import { formatBytes, formatNumber } from '../format.ts';
import { ignorable, messageOf } from '../text/requests.ts';
import { SIGNS } from '../tree/kinds.ts';
import { TreePatterns } from '../tree/TreePatterns.tsx';
import { TableChangesList } from './TableChangesList.tsx';
import { TableDiffView } from './TableDiffView.tsx';
import { TableHeatmap } from './TableHeatmap.tsx';
import { tabKeyTarget } from '../tabs.ts';
import { useChangeKeys } from '../useChangeKeys.ts';

interface TableResultProps {
  client: WorkerClient<DeltasticRequests>;
  summary: TableSummary;
  names: { a: string; b: string };
  /** whether the files are the same byte for byte */
  identicalBytes: boolean;
  /** matches the rows by this column and compares again */
  onMatchByKey: (column: string) => void;
  /** Excel: the sheet to show first if the workbooks have it (the one shown before comparing again) */
  preferredSheet: string | null;
  onSheet: (name: string) => void;
}

/**
 * A table comparison; for Excel workbooks with tabs for the sheets, each sheet compared on its own (the worker
 * switches with `tableSheet`).
 */
export function TableResult({
  client,
  summary: first,
  names,
  identicalBytes,
  onMatchByKey,
  preferredSheet,
  onSheet,
}: TableResultProps) {
  const [summary, setSummary] = useState(first);
  const [error, setError] = useState<string | null>(null);
  // a later click wins over an earlier answer
  const latest = useRef(0);
  const [preferred] = useState(preferredSheet);

  const select = (index: number) => {
    const request = ++latest.current;
    setError(null);
    client
      .request('tableSheet', { index })
      .then((shown) => {
        if (request === latest.current) {
          setSummary(shown);
          const name = shown.sheets?.[shown.sheet]?.name;
          if (name !== undefined) {
            onSheet(name);
          }
        }
      })
      .catch((reason: unknown) => {
        if (!ignorable(reason)) {
          setError(messageOf(reason));
        }
      });
  };

  useEffect(() => {
    const index = first.sheets?.findIndex((sheet) => sheet.name === preferred) ?? -1;
    if (index >= 0 && index !== first.sheet) {
      select(index);
    }
    // once, for the comparison this component was made for
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const sheet = (
    <TableSheetResult
      key={summary.sheet}
      client={client}
      summary={summary}
      names={names}
      identicalBytes={identicalBytes}
      onMatchByKey={onMatchByKey}
    />
  );
  // the tabs stay mounted while the sheet below them is replaced, so they keep the keyboard focus
  return (
    <section className="text-result tree-result table-result" aria-label="Result">
      {summary.sheets ? (
        <>
          <SheetTabs sheets={summary.sheets} current={summary.sheet} onSelect={select} />
          {error && <p className="error">{error}</p>}
          <div role="tabpanel" id={SHEET_PANEL} aria-labelledby={sheetTabId(summary.sheet)}>
            {sheet}
          </div>
        </>
      ) : (
        sheet
      )}
    </section>
  );
}

const SHEET_PANEL = 'sheet-panel';
const sheetTabId = (index: number) => `sheet-tab-${index}`;

/**
 * One tab per sheet, with its number of changes; sheets only in one workbook say so. Keyboard as in the ARIA tabs
 * pattern: one tab stop, arrow keys / Home / End switch the sheet.
 */
function SheetTabs({
  sheets,
  current,
  onSelect,
}: {
  sheets: SheetInfo[];
  current: number;
  onSelect: (index: number) => void;
}) {
  const buttons = useRef<Array<HTMLButtonElement | null>>([]);
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const focused = buttons.current.findIndex((button) => button === document.activeElement);
    const to = tabKeyTarget(event, focused >= 0 ? focused : current, sheets.length);
    if (to === null) {
      return;
    }
    event.preventDefault();
    buttons.current[to]?.focus();
    if (to !== current) {
      onSelect(to);
    }
  };
  return (
    <div className="sheet-tabs" role="tablist" aria-label="Sheets" data-testid="sheet-tabs" onKeyDown={onKeyDown}>
      {sheets.map((sheet, index) => {
        const where = sheet.a === null ? ' (only in B)' : sheet.b === null ? ' (only in A)' : '';
        const renamed = sheet.a !== null && sheet.b !== null && sheet.a !== sheet.b ? `${sheet.a} → ` : '';
        return (
          <button
            key={index}
            ref={(button) => {
              buttons.current[index] = button;
            }}
            id={sheetTabId(index)}
            type="button"
            role="tab"
            aria-selected={index === current}
            aria-controls={SHEET_PANEL}
            tabIndex={index === current ? 0 : -1}
            className={sheet.changes > 0 ? 'changed' : 'same'}
            onClick={() => index !== current && onSelect(index)}
          >
            {renamed}
            {sheet.name}
            {where} <span className="count">{sheet.changes === 0 ? '=' : formatNumber(sheet.changes)}</span>
          </button>
        );
      })}
    </div>
  );
}

interface TableSheetResultProps {
  client: WorkerClient<DeltasticRequests>;
  summary: TableSummary;
  names: { a: string; b: string };
  /** whether the files are the same byte for byte */
  identicalBytes: boolean;
  onMatchByKey: (column: string) => void;
}

/** A table comparison: summary, the patterns per column, the heatmap, the grid and the change list - linked. */
function TableSheetResult({ client, summary, names, identicalBytes, onMatchByKey }: TableSheetResultProps) {
  const [current, setCurrent] = useState<number | null>(null);
  const [columns, setColumns] = useState<TableColumnInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [group, setGroup] = useState<PatternGroup | null>(null);
  const { stats, changes } = summary;

  useEffect(() => {
    client
      .request('tableColumns', {})
      .then(setColumns)
      .catch((reason: unknown) => {
        if (!ignorable(reason)) {
          setError(messageOf(reason));
        }
      });
  }, [client]);

  const [tab, setTab] = useState<TableTab>('columns');
  const selectGroup = (chosen: PatternGroup) => {
    setGroup(chosen);
    setTab('values');
    client
      .request('tableChanges', { from: 0, count: 1, filter: 'all', group: chosen.id })
      .then(({ entries }) => setCurrent(entries[0]?.number ?? null))
      .catch((reason: unknown) => setError(messageOf(reason)));
  };
  // a column (statistics, heatmap): the group of its changed cells
  const selectColumn = (name: string) => {
    client
      .request('tablePatterns', { limit: MAX_GROUPS })
      .then(({ groups }) => {
        const found = groups.find((candidate) => candidate.kind === 'changed' && candidate.pointer === name);
        if (found) {
          selectGroup(found);
        }
      })
      .catch((reason: unknown) => setError(messageOf(reason)));
  };
  const download = (format: TableExportFormat) => {
    setError(null);
    client
      .request('tableExport', { format, names })
      .then((blob) => saveBlob(blob, `changes.${format}`))
      .catch((reason: unknown) => setError(messageOf(reason)));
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

  const { suggestion } = summary;
  return (
    <>
      <div className="summary" data-testid="summary">
        <p className="stats">
          {changes === 0 ? (
            <span className="identical">No differences in the data{optionsNote(summary)}.</span>
          ) : (
            <>
              <span className="stat modified">
                {SIGNS.changed}
                {formatNumber(stats.cellsChanged)} {stats.cellsChanged === 1 ? 'cell' : 'cells'} changed
                {stats.rowsChanged > 0 &&
                  ` (in ${formatNumber(stats.rowsChanged)} ${plural(stats.rowsChanged, 'row')})`}
              </span>
              <span className="stat added">
                {SIGNS.added}
                {formatNumber(stats.rowsAdded)} {plural(stats.rowsAdded, 'row')} added
              </span>
              <span className="stat removed">
                {SIGNS.removed}
                {formatNumber(stats.rowsRemoved)} {plural(stats.rowsRemoved, 'row')} removed
              </span>
              {stats.columnsAdded > 0 && (
                <span className="stat added">
                  {SIGNS.added}
                  {formatNumber(stats.columnsAdded)} {plural(stats.columnsAdded, 'column')} added
                </span>
              )}
              {stats.columnsRemoved > 0 && (
                <span className="stat removed">
                  {SIGNS.removed}
                  {formatNumber(stats.columnsRemoved)} {plural(stats.columnsRemoved, 'column')} removed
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
        <p className="reformat-notice hint">{tableHint(summary)}</p>
        {suggestion && (
          <div className="reformat-notice" role="note" data-testid="key-suggestion">
            <p>
              Rows are compared by position, but <code>{suggestion.column}</code> identifies them and{' '}
              {formatNumber(suggestion.mismatched)} {suggestion.mismatched === 1 ? 'row is' : 'rows are'} compared with
              a row of a different <code>{suggestion.column}</code>, or removed and added again - probably rows were
              inserted, removed or re-sorted.{' '}
              <button type="button" className="link" onClick={() => onMatchByKey(suggestion.column)}>
                Match rows by {suggestion.column}
              </button>
            </p>
          </div>
        )}
        {notices(summary).length > 0 && (
          <ul className="notices">
            {notices(summary).map((notice) => (
              <li key={notice}>{notice}</li>
            ))}
          </ul>
        )}
      </div>

      {error && <p className="error">{error}</p>}
      {changes > 0 && columns && (
        <>
          <TreePatterns
            load={(limit) => client.request('tablePatterns', { limit })}
            note="changed cells per column, and what they have in common"
            selected={group}
            onSelect={selectGroup}
          />
          <TableAnalysis
            client={client}
            tab={tab}
            onTab={setTab}
            group={group}
            onSelectColumn={selectColumn}
            byKey={summary.keyColumns.length > 0}
          />
          <TableHeatmap
            client={client}
            columns={columns}
            // the merged rows: every row of B, and the rows only A has
            rows={stats.rowsB + stats.rowsRemoved}
            onSelectColumn={selectColumn}
          />
          <div className="diff-toolbar">
            <span className="downloads" data-testid="table-export">
              Export:{' '}
              <button type="button" className="link" onClick={() => download('json')}>
                JSON
              </button>{' '}
              ·{' '}
              <button type="button" className="link" onClick={() => download('csv')}>
                CSV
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
          <TableDiffView client={client} columns={columns} current={current} onSelect={setCurrent} />
          <TableChangesList
            client={client}
            count={changes}
            current={current}
            onSelect={setCurrent}
            group={group}
            onClearGroup={() => setGroup(null)}
          />
        </>
      )}
    </>
  );
}

/** Pattern groups looked through for a column's group (as many as the patterns list loads). */
const MAX_GROUPS = 500;

const plural = (count: number, word: string) => (count === 1 ? word : `${word}s`);

const DELIMITERS: Record<string, string> = { ',': 'comma', ';': 'semicolon', '\t': 'tab', '|': 'pipe' };

/** How the tables were compared. */
function tableHint(summary: TableSummary): string {
  const header = summary.header
    ? 'Columns are matched by name (their order doesn’t count).'
    : 'No header row found: columns are numbered and matched by position.';
  const rows =
    summary.keyColumns.length > 0
      ? `Rows are matched by ${summary.keyColumns.join(' + ')} (their order doesn’t count).`
      : 'Rows are compared by position, like lines.';
  return `Compared as tables. ${header} ${rows}`;
}

function notices(summary: TableSummary): string[] {
  const list: string[] = [];
  if (summary.unknownKeys.length > 0) {
    list.push(
      `Key ${plural(summary.unknownKeys.length, 'column')} not in both files: ${summary.unknownKeys.join(', ')}.`,
    );
  }
  const { a, b } = summary.duplicateKeys;
  if (a + b > 0) {
    list.push(
      `The key is not unique: ${formatNumber(a)} rows in A and ${formatNumber(b)} in B repeat a key; rows with the same key are paired in order.`,
    );
  }
  if (!summary.exact) {
    list.push('The tables differ too much to be aligned row by row everywhere; some rows are paired by position.');
  }
  return list;
}

function optionsNote(summary: TableSummary): string {
  const { options } = summary;
  return options.ignoreColumns.length > 0 || options.ignoreCase || options.trimWhitespace
    ? ' (with the current options)'
    : '';
}

function Side({ label, name, info }: { label: string; name: string; info: TableSideInfo }) {
  if (info.format === 'xlsx' && info.sheet === null) {
    return (
      <>
        <dt>{label}</dt>
        <dd>
          <span className="name">{name}</span> · Excel, {formatNumber(info.sheets)} {plural(info.sheets, 'sheet')} · no
          such sheet
        </dd>
      </>
    );
  }
  const format =
    info.format === 'csv'
      ? `CSV (${DELIMITERS[info.delimiter] ?? info.delimiter})`
      : `Excel, sheet “${info.sheet}” of ${formatNumber(info.sheets)}`;
  return (
    <>
      <dt>{label}</dt>
      <dd>
        <span className="name">{name}</span> · {format} · {formatBytes(info.sizeBytes)} · {formatNumber(info.rows)}{' '}
        {plural(info.rows, 'row')} × {formatNumber(info.columns)} {plural(info.columns, 'column')}
      </dd>
    </>
  );
}
