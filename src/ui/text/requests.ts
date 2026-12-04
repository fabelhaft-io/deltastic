import { RequestError } from '../../worker/client.ts';

/** Superseded and cancelled requests are expected while scrolling, typing and switching views. */
export function ignorable(reason: unknown): boolean {
  return reason instanceof RequestError && (reason.code === 'superseded' || reason.code === 'cancelled');
}

export function messageOf(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}
