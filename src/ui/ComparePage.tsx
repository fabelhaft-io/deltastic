import { useState } from 'react';
import { FileSlot } from './FileSlot.tsx';
import { formatBytes, formatNumber } from './format.ts';
import { useComparison, type ComparisonState } from './useComparison.ts';

export function ComparePage() {
  const [a, setA] = useState<File | null>(null);
  const [b, setB] = useState<File | null>(null);
  const { state, start, cancel } = useComparison();
  const running = state.status === 'running';

  return (
    <>
      <section className="file-slots" aria-label="Files to compare">
        <FileSlot label="Original (A)" file={a} onFile={setA} />
        <FileSlot label="Changed (B)" file={b} onFile={setB} />
      </section>

      <div className="actions">
        <button type="button" disabled={!a || !b || running} onClick={() => a && b && start(a, b)}>
          Compare
        </button>
        {running && (
          <button type="button" className="secondary" onClick={cancel}>
            Cancel
          </button>
        )}
      </div>

      <section className="status" aria-live="polite" data-testid="status">
        <Status state={state} />
      </section>
    </>
  );
}

function Status({ state }: { state: ComparisonState }) {
  switch (state.status) {
    case 'idle':
      return null;
    case 'running':
      return state.progress ? (
        <p>
          <progress value={state.progress.done} max={Math.max(state.progress.total, 1)} /> Comparing{' '}
          {formatBytes(state.progress.done)} of {formatBytes(state.progress.total)}…
        </p>
      ) : (
        <p>Comparing…</p>
      );
    case 'cancelled':
      return <p>Cancelled.</p>;
    case 'failed':
      return <p className="error">The comparison failed: {state.message}</p>;
    case 'done': {
      const { identical, sizeA, sizeB, firstDifferenceAt } = state.result;
      if (identical) {
        return <p className="result identical">The files are identical ({formatBytes(sizeA)}).</p>;
      }
      return (
        <p className="result different">
          The files differ: first difference at byte {formatNumber(firstDifferenceAt ?? 0)} (A: {formatBytes(sizeA)}, B:{' '}
          {formatBytes(sizeB)}). Line-by-line and structural comparison are coming soon.
        </p>
      );
    }
  }
}
