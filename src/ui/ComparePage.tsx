import { useEffect, useMemo, useRef, useState } from 'react';
import { DEFAULT_TEXT_DIFF_OPTIONS } from '../core/diff/text/compare.ts';
import { LIMITS } from '../core/limits.ts';
import { DEFAULT_REFORMAT_SETTINGS } from '../core/reformat/prepare.ts';
import { DEFAULT_STRUCTURE_SETTINGS } from '../core/diff/tree/compare.ts';
import type { ArrayRule } from '../core/normalize/tree.ts';
import type { Progress } from '../worker/client.ts';
import { SwapIcon } from './brand/icons.tsx';
import { storeByStructure, storedByStructure } from './compareMode.ts';
import { EXAMPLES, type Example } from './examples.ts';
import { FileSlot } from './FileSlot.tsx';
import { formatBytes, formatNumber } from './format.ts';
import { EMPTY_SLOT, inputToFile, sameInput, slotInput, type Input, type SlotState } from './inputs.ts';
import { largeWarning as largeFileWarning } from './largeWarning.ts';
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

/** The default settings, with "Compare by structure / as text" as last chosen (`compareMode.ts`). */
function initialSettings(): CompareSettings {
  const byStructure = storedByStructure();
  return byStructure === null
    ? DEFAULT_SETTINGS
    : { ...DEFAULT_SETTINGS, structure: { ...DEFAULT_SETTINGS.structure, enabled: byStructure } };
}

/** What the main button does: it is "Cancel" while a comparison runs, "Clear" while the result shows the inputs. */
type MainAction = 'cancel' | 'clear' | 'compare';

interface ComparePageProps {
  /** whether a result (or the progress towards one) is shown */
  onResultShown: (shown: boolean) => void;
}

export function ComparePage({ onResultShown }: ComparePageProps) {
  const [slotA, setSlotA] = useState<SlotState>(EMPTY_SLOT);
  const [slotB, setSlotB] = useState<SlotState>(EMPTY_SLOT);
  const a = useMemo(() => slotInput(slotA), [slotA]);
  const b = useMemo(() => slotInput(slotB), [slotB]);
  const [settings, setSettings] = useState<CompareSettings>(initialSettings);
  const [largeWarning, setLargeWarning] = useState<string | null>(null);
  // Excel: the sheet shown last, shown again when the same files are compared again (e.g. with other options)
  const [sheet, setSheet] = useState<string | null>(null);
  const { state, start, cancel, reset } = useComparison();
  // the inputs and settings of the last comparison: changing settings re-runs it, changing inputs waits for "Compare"
  const lastRun = useRef<{ a: Input; b: Input; settings: CompareSettings } | null>(null);
  // what the main button said when the pointer pressed it (see its `onClick`)
  const pressedAction = useRef<MainAction | null>(null);
  const running = state.status === 'running';
  const resultShown = state.status !== 'idle';
  useEffect(() => onResultShown(resultShown), [onResultShown, resultShown]);

  function run(inputA: Input, inputB: Input, runSettings: CompareSettings, confirmed: boolean) {
    const fileA = inputToFile(inputA, 'A');
    const fileB = inputToFile(inputB, 'B');
    const warning = confirmed ? null : largeFileWarning(fileA, fileB, runSettings);
    setLargeWarning(warning);
    if (warning) {
      return;
    }
    lastRun.current = { a: inputA, b: inputB, settings: runSettings };
    start(fileA, fileB, runSettings);
  }

  /**
   * Runs the last comparison again (other settings, or the sides swapped) if its result is shown or it is still
   * running; after "Cancel" or a failure a changed option waits for "Compare". Returns whether it ran.
   */
  function rerunIfShown(inputA: Input | null, inputB: Input | null, runSettings: CompareSettings): boolean {
    const last = lastRun.current;
    if (inputA && inputB && last && (state.status === 'done' || state.status === 'running')) {
      const same = sameInput(last.a, inputA) && sameInput(last.b, inputB);
      const swapped = sameInput(last.a, inputB) && sameInput(last.b, inputA);
      if (same || swapped) {
        run(inputA, inputB, runSettings, true);
        return true;
      }
    }
    return false;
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
    // a warning about the files before: "Compare anyway" would compare these unchecked
    setLargeWarning(null);
    if (!slotInput(next) && state.status !== 'idle') {
      reset();
      lastRun.current = null;
      setSheet(null);
    }
  }

  // the result shows exactly these inputs with these settings: the main button clears instead of comparing again
  // (settings are replaced as a whole on every change, so the same object means the same settings)
  const shownCurrent =
    state.status === 'done' &&
    lastRun.current !== null &&
    lastRun.current.settings === settings &&
    sameInput(lastRun.current.a, a) &&
    sameInput(lastRun.current.b, b);
  const mainAction: MainAction = running ? 'cancel' : shownCurrent ? 'clear' : 'compare';

  function changeSettings(next: CompareSettings) {
    if (next.structure.enabled !== settings.structure.enabled) {
      storeByStructure(next.structure.enabled);
    }
    setSettings(next);
    rerunIfShown(a, b, next);
  }

  /** "Match by key" in a result: compared at once, also if a side was edited since (as "Compare" would). */
  function matchByKey(next: CompareSettings) {
    setSettings(next);
    if (!rerunIfShown(a, b, next) && a && b) {
      run(a, b, next, false);
    }
  }

  function act(action: MainAction) {
    if (action === 'cancel') {
      // it may have finished between press and click: a finished result stays
      if (running) {
        cancel();
      }
    } else if (action === 'clear') {
      clearAll();
    } else if (a && b) {
      setSheet(null);
      run(a, b, settings, false);
    }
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
            setLargeWarning(null);
            rerunIfShown(b, a, settings);
          }}
        >
          <SwapIcon />
        </button>
        <FileSlot label="Changed (B)" side="B" slot={slotB} onChange={(next) => changeSlot('b', next)} />
      </section>

      <div className="actions">
        {/*
          One button for all three actions, and the click does what it said when it was pressed: pressing it leaves a
          text option (Key columns, Ignore, ...), which applies the option and may re-run the comparison - so the
          button turns into "Cancel" between press and click. Typing an option and clicking "Clear" clears (the
          option stays), clicking "Compare" compares with it. Keyboard clicks (detail 0) have no press before them.
        */}
        <button
          type="button"
          className={mainAction === 'cancel' ? 'secondary' : 'primary'}
          title={mainAction === 'clear' ? 'Clear both sides and the result' : undefined}
          disabled={mainAction === 'compare' && (!a || !b)}
          onPointerDown={() => {
            pressedAction.current = mainAction;
          }}
          onClick={(event) => {
            const pressed = pressedAction.current;
            pressedAction.current = null;
            act(event.detail > 0 && pressed ? pressed : mainAction);
          }}
        >
          {mainAction === 'cancel' ? 'Cancel' : mainAction === 'clear' ? 'Clear' : 'Compare'}
        </button>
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
          onMatchByKey={({ path, key }) => matchByKey(withArrayRule(settings, { path, mode: 'key', key }))}
        />
      )}
      {state.status === 'done' && state.result.kind === 'table' && (
        <TableResult
          key={state.run}
          client={state.client}
          summary={state.result.summary}
          names={state.names}
          identicalBytes={state.result.identicalBytes}
          onMatchByKey={(column) => matchByKey(withKeyColumns(settings, [column]))}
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
