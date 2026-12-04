import { useCallback, useEffect, useRef, useState } from 'react';
import type { BytesComparison } from '../core/diff/bytes.ts';
import { createClient, RequestError, type Progress, type WorkerClient } from '../worker/client.ts';
// inline = started from a blob: URL, so the worker inherits the page's Content Security Policy (vite.config.ts)
import DeltasticWorker from '../worker/main.ts?worker&inline';
import type { DeltasticRequests } from '../worker/protocol.ts';

export type ComparisonState =
  | { status: 'idle' }
  | { status: 'running'; progress: Progress | null }
  | { status: 'done'; result: BytesComparison }
  | { status: 'cancelled' }
  | { status: 'failed'; message: string };

/** Runs one comparison per fresh worker; starting a new one or cancelling terminates the previous worker. */
export function useComparison() {
  const [state, setState] = useState<ComparisonState>({ status: 'idle' });
  const clientRef = useRef<WorkerClient<DeltasticRequests> | null>(null);

  useEffect(() => () => clientRef.current?.terminate(), []);

  const start = useCallback((a: File, b: File) => {
    clientRef.current?.terminate();
    const client = createClient<DeltasticRequests>(new DeltasticWorker());
    clientRef.current = client;
    const isCurrent = () => clientRef.current === client;

    setState({ status: 'running', progress: null });
    client
      .request(
        'compare',
        { a, b },
        { onProgress: (progress) => isCurrent() && setState({ status: 'running', progress }) },
      )
      .then((result) => {
        if (isCurrent()) {
          setState({ status: 'done', result });
        }
      })
      .catch((error: unknown) => {
        if (!isCurrent()) {
          return;
        }
        if (error instanceof RequestError && error.code === 'cancelled') {
          setState({ status: 'cancelled' });
        } else {
          setState({ status: 'failed', message: error instanceof Error ? error.message : String(error) });
        }
      });
  }, []);

  const cancel = useCallback(() => clientRef.current?.terminate(), []);

  return { state, start, cancel };
}
