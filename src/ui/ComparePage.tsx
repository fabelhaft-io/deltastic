import { useEffect, useMemo, useRef, useState } from 'react';
import { DEFAULT_TEXT_DIFF_OPTIONS } from '../core/diff/text/compare.ts';
import { isWorkbookName } from '../core/formats/xlsx/workbook.ts';
import { LIMITS } from '../core/limits.ts';
import { DEFAULT_REFORMAT_SETTINGS } from '../core/reformat/prepare.ts';
import { DEFAULT_STRUCTURE_SETTINGS } from '../core/diff/tree/compare.ts';
import type { ArrayRule } from '../core/normalize/tree.ts';
import type { Progress } from '../worker/client.ts';
import { SwapIcon } from './brand/icons.tsx';
import { EXAMPLES, type Example } from './examples.ts';
import { FileSlot } from './FileSlot.tsx';
import { formatBytes, formatNumber } from './format.ts';
import { EMPTY_SLOT, inputToFile, sameInput, slotInput, type Input, type SlotState } from './inputs.ts';
import { OptionsBar } from './OptionsBar.tsx';
import { BytesResult } from './text/BytesResult.tsx';
import { TextResult } from './text/TextResult.tsx';
import { TableResult } from './table/TableResult.tsx';
import { TreeResult } from './tree/TreeResult.tsx';
import { useComparison, type CompareSettings } from './useComparison.ts';

const DEFAULT_SETTINGS: CompareSettings = {
  options: DEFAULT_TEXT_DIFF_OPTIONS,
  reformat: DEFAULT_REFORMAT_SETTINGS,
  structure: DEFAULT_STRUCTURE_SETTINGS,
};

/** Names of files that are compared by structure (as trees) when both sides have one. */
const TREE_NAME = /\.(json5?|xml)$/i;

interface ComparePageProps {
  /** whether a result (or the progress towards one) is shown */
  onResultShown: (shown: boolean) => void;
}

export function ComparePage({ onResultShown }: ComparePageProps) {
  const [slotA, setSlotA] = useState<SlotState>(EMPTY_SLOT);
  const [slotB, setSlotB] = useState<SlotState>(EMPTY_SLOT);
  const a = useMemo(() => slotInput(slotA), [slotA]);
  const b = useMemo(() => slotInput(slotB), [slotB]);
  const [settings, setSettings] = useState<CompareSettings>(DEFAULT_SETTINGS);
  const [largeWarning, setLargeWarning] = useState<string | null>(null);
  // Excel: the sheet shown last, shown again when the same files are compared again (e.g. with other options)
  const [sheet, setSheet] = useState<string | null>(null);
  const { state, start, cancel, reset } = useComparison();
  // the inputs of the last comparison: changing settings re-runs it, changing inputs waits for "Compare"
  const lastRun = useRef<{ a: Input; b: Input } | null>(null);
  const running = state.status === 'running';
  const resultShown = state.status !== 'idle';
  useEffect(() => onResultShown(resultShown), [onResultShown, resultShown]);

  function run(inputA: Input, inputB: Input, runSettings: CompareSettings, confirmed: boolean) {
    const fileA = inputToFile(inputA, 'A');
    const fileB = inputToFile(inputB, 'B');
    const largest = Math.max(fileA.size, fileB.size);
    // Excel files are compressed: they need more work per byte
    const limits = isWorkbookName(fileA.name) || isWorkbookName(fileB.name) ? LIMITS.xlsx : LIMITS.text;
    if (!confirmed && largest > limits.softBytes && largest <= limits.hardBytes) {
      // JSON / XML by structure: held in memory as trees, however large (the worker falls back to text if needed)
      const byStructure =
        runSettings.structure.enabled &&
        largest <= LIMITS.tree.hardBytes &&
        TREE_NAME.test(fileA.name) &&
        TREE_NAME.test(fileB.name);
      setLargeWarning(
        `These files are large (${formatBytes(fileA.size)} and ${formatBytes(fileB.size)}). Comparing them may take ` +
          (limits === LIMITS.text && largest > LIMITS.text.indexBytes && !byStructure
            ? 'a while; they are compared from an index of their lines, so they never have to fit into memory.'
            : 'a while and needs a lot of memory.'),
      );
      return;
    }
    setLargeWarning(null);
    lastRun.current = { a: inputA, b: inputB };
    start(fileA, fileB, runSettings);
  }

  function rerunIfShown(inputA: Input | null, inputB: Input | null, runSettings: CompareSettings) {
    const last = lastRun.current;
    if (inputA && inputB && last && state.status !== 'idle') {
      const same = sameInput(last.a, inputA) && sameInput(last.b, inputB);
      const swapped = sameInput(last.a, inputB) && sameInput(last.b, inputA);
      if (same || swapped) {
        run(inputA, inputB, runSettings, true);
      }
    }
  }

  function tryExample(example: Example) {
    const inputA: Input = { kind: 'text', text: example.a };
    const inputB: Input = { kind: 'text', text: example.b };
    setSlotA({ mode: 'text', file: null, text: example.a });
    setSlotB({ mode: 'text', file: null, text: example.b });
    setSheet(null);
    run(inputA, inputB, settings, true);
  }

  /** Both sides and the result cleared: back to the empty page (the options stay). */
  function clearAll() {
    reset();
    lastRun.current = null;
    setSlotA(EMPTY_SLOT);
    setSlotB(EMPTY_SLOT);
    setSheet(null);
    setLargeWarning(null);
  }

  /**
   * A side changed in its box. Emptied ("Clear text", "Remove file", deleting the text): the result shown no longer
   * belongs to anything, so it goes (and a running comparison stops); the empty page returns once both are empty.
   */
  function changeSlot(side: 'a' | 'b', next: SlotState) {
    (side === 'a' ? setSlotA : setSlotB)(next);
    if (!slotInput(next)) {
      if (state.status !== 'idle') {
        reset();
        lastRun.current = null;
        setSheet(null);
      }
      setLargeWarning(null);
    }
  }

  // the result shows exactly these inputs: the main button clears instead of comparing the same again
  const shownCurrent =
    state.status === 'done' &&
    lastRun.current !== null &&
    sameInput(lastRun.current.a, a) &&
    sameInput(lastRun.current.b, b);

  function changeSettings(next: CompareSettings) {
    setSettings(next);
    rerunIfShown(a, b, next);
  }

  return (
    <>
      <section className="file-slots" aria-label="Files to compare">
        <FileSlot label="Original (A)" side="A" slot={slotA} onChange={(next) => changeSlot('a', next)} />
        <button
          type="button"
          className="swap"
          title="Swap A and B"
          aria-label="Swap A and B"
          disabled={!a && !b}
          onClick={() => {
            setSlotA(slotB);
            setSlotB(slotA);
            rerunIfShown(b, a, settings);
          }}
        >
          <SwapIcon />
        </button>
        <FileSlot label="Changed (B)" side="B" slot={slotB} onChange={(next) => changeSlot('b', next)} />
      </section>

      <div className="actions">
        {running ? (
          <button type="button" className="secondary" onClick={cancel}>
            Cancel
          </button>
        ) : shownCurrent ? (
          <button type="button" className="primary" title="Clear both sides and the result" onClick={clearAll}>
            Clear
          </button>
        ) : (
          <button
            type="button"
            className="primary"
            disabled={!a || !b}
            onClick={() => {
              setSheet(null);
              if (a && b) {
                run(a, b, settings, false);
              }
            }}
          >
            Compare
          </button>
        )}
      </div>

      {largeWarning && (
        <div className="warning" role="alert">
          <p>{largeWarning}</p>
          <button type="button" onClick={() => a && b && run(a, b, settings, true)}>
            Compare anyway
          </button>{' '}
          <button type="button" className="secondary" onClick={() => setLargeWarning(null)}>
            Not now
          </button>
        </div>
      )}

      {state.status === 'idle' && !a && !b && <Welcome onExample={tryExample} />}

      <OptionsBar settings={settings} onChange={changeSettings} />

      <section className="status" aria-live="polite" data-testid="status">
        {state.status === 'running' && <Running progress={state.progress} />}
        {state.status === 'cancelled' && <p>Cancelled.</p>}
        {state.status === 'failed' && <p className="error">The comparison failed: {state.message}</p>}
        {state.status === 'done' && state.result.kind === 'bytes' && (
          <BytesResult reason={state.result.reason} bytes={state.result.bytes} problem={state.result.problem} />
        )}
      </section>

      {state.status === 'done' && state.result.kind === 'text' && (
        <TextResult
          key={state.run}
          client={state.client}
          summary={state.result.summary}
          reformat={state.result.reformat}
          structureError={state.result.structureError}
          names={state.names}
          identicalBytes={state.result.identicalBytes}
        />
      )}
      {state.status === 'done' && state.result.kind === 'tree' && (
        <TreeResult
          key={state.run}
          client={state.client}
          summary={state.result.summary}
          names={state.names}
          identicalBytes={state.result.identicalBytes}
          onMatchByKey={({ path, key }) => changeSettings(withArrayRule(settings, { path, mode: 'key', key }))}
        />
      )}
      {state.status === 'done' && state.result.kind === 'table' && (
        <TableResult
          key={state.run}
          client={state.client}
          summary={state.result.summary}
          names={state.names}
          identicalBytes={state.result.identicalBytes}
          onMatchByKey={(column) => changeSettings(withKeyColumns(settings, [column]))}
          preferredSheet={sheet}
          onSheet={setSheet}
        />
      )}
    </>
  );
}

/** The settings with a rule for one array path, replacing an earlier rule for the same path. */
function withArrayRule(settings: CompareSettings, rule: ArrayRule): CompareSettings {
  const { structure } = settings;
  const arrays = [...structure.options.arrays.filter((existing) => existing.path !== rule.path), rule];
  return { ...settings, structure: { ...structure, options: { ...structure.options, arrays } } };
}

/** The settings with rows matched by these columns. */
function withKeyColumns(settings: CompareSettings, keyColumns: string[]): CompareSettings {
  const { structure } = settings;
  const table = { ...structure.table, options: { ...structure.table.options, keyColumns } };
  return { ...settings, structure: { ...structure, table } };
}

/** The empty page: what the tool does, and examples to try. */
function Welcome({ onExample }: { onExample: (example: Example) => void }) {
  return (
    <section className="welcome" aria-labelledby="welcome-heading" data-testid="welcome">
      <h2 id="welcome-heading">Paste two texts or drop two files - nothing is uploaded</h2>
      <ul className="features">
        <li>
          <strong>Text</strong> line by line and word by word, with search and folded unchanged lines - files up to{' '}
          {formatBytes(LIMITS.text.hardBytes)}.
        </li>
        <li>
          <strong>JSON, JSON5 and XML</strong> by structure: arrays matched by key, and patterns such as “every price
          +5&nbsp;%”.
        </li>
        <li>
          <strong>CSV and Excel</strong> as tables: rows matched by a key column, changed cells, statistics per column.
        </li>
      </ul>
      <p className="examples">
        <span>Try an example:</span>
        {EXAMPLES.map((example) => (
          <button key={example.id} type="button" className="secondary" onClick={() => onExample(example)}>
            {example.label}
          </button>
        ))}
      </p>
    </section>
  );
}

const PHASES: Record<string, string> = {
  'read A': 'Reading A',
  'read B': 'Reading B',
  'format A': 'Reading and formatting A',
  'format B': 'Reading and formatting B',
  read: 'Reading',
  'parse A': 'Reading A',
  'parse B': 'Reading B',
  compare: 'Comparing',
  index: 'Indexing lines',
  diff: 'Comparing',
  pair: 'Pairing changed lines',
  bytes: 'Comparing the bytes',
};

function Running({ progress }: { progress: Progress | null }) {
  if (!progress) {
    return <p>Starting…</p>;
  }
  const label = PHASES[progress.phase] ?? progress.phase;
  const percent = progress.total > 0 ? Math.floor((progress.done / progress.total) * 100) : 0;
  return (
    <p>
      <progress value={progress.done} max={Math.max(progress.total, 1)} /> {label}… {formatNumber(percent)} %
    </p>
  );
}
