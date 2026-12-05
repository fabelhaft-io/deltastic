import { useCallback, useEffect, useRef, useState } from 'react';
import type { TextDiffOptions } from '../core/diff/text/compare.ts';
import type { ReformatSettings } from '../core/reformat/prepare.ts';
import type { StructureSettings } from '../core/diff/tree/compare.ts';
import { createClient, RequestError, type Progress, type WorkerClient } from '../worker/client.ts';
// inline = started from a blob: URL, so the worker inherits the page's Content Security Policy (vite.config.ts)
import DeltasticWorker from '../worker/main.ts?worker&inline';
import type { CompareResult, DeltasticRequests } from '../worker/protocol.ts';

export type ComparisonState =
  | { status: 'idle' }
  | { status: 'running'; progress: Progress | null }
  | {
      status: 'done';
      /** increases with every comparison - a key for views that must start fresh */
      run: number;
      result: CompareResult;
      /** the worker holding the comparison; views request their pages from it */
      client: WorkerClient<DeltasticRequests>;
      names: { a: string; b: string };
    }
  | { status: 'cancelled' }
  | { status: 'failed'; message: string };

/** Everything a comparison is run with, besides the files. */
export interface CompareSettings {
  options: TextDiffOptions;
  reformat: ReformatSettings;
  structure: StructureSettings;
}

/** Runs one comparison per fresh worker; starting a new one or cancelling terminates the previous worker. */
export function useComparison() {
  const [state, setState] = useState<ComparisonState>({ status: 'idle' });
  const clientRef = useRef<WorkerClient<DeltasticRequests> | null>(null);
  const runRef = useRef(0);

  useEffect(() => () => clientRef.current?.terminate(), []);

  const start = useCallback((a: File, b: File, { options, reformat, structure }: CompareSettings) => {
    clientRef.current?.terminate();
    const client = createClient<DeltasticRequests>(new DeltasticWorker());
    clientRef.current = client;
    const run = ++runRef.current;
    const isCurrent = () => clientRef.current === client;

    setState({ status: 'running', progress: null });
    client
      .request(
        'compare',
        { a, b, names: { a: a.name, b: b.name }, options, reformat, structure },
        { onProgress: (progress) => isCurrent() && setState({ status: 'running', progress }) },
      )
      .then((result) => {
        if (isCurrent()) {
          setState({ status: 'done', run, result, client, names: { a: a.name, b: b.name } });
        }
      })
      .catch((error: unknown) => {
        if (!isCurrent()) {
          return;
        }
        if (error instanceof RequestError && error.code === 'cancelled') {
          setState({ status: 'cancelled' });
        } else if (error instanceof RequestError && error.code === 'crashed') {
          setState({
            status: 'failed',
            message: `the comparison stopped unexpectedly (${error.message}) - the files may be too large for this browser`,
          });
        } else {
          setState({ status: 'failed', message: error instanceof Error ? error.message : String(error) });
        }
      });
  }, []);

  const cancel = useCallback(() => clientRef.current?.terminate(), []);

  /** Back to no comparison: the worker (and the files it holds) is dropped. */
  const reset = useCallback(() => {
    clientRef.current?.terminate();
    clientRef.current = null;
    setState({ status: 'idle' });
  }, []);

  return { state, start, cancel, reset };
}
