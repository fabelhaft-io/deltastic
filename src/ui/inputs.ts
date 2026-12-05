import { formatBytes, formatNumber } from './format.ts';

/** One side of the comparison: a file, or text pasted into the page. */
export type Input = { kind: 'file'; file: File } | { kind: 'text'; text: string };

export type Side = 'A' | 'B';

export function inputName(input: Input, side: Side): string {
  return input.kind === 'file' ? input.file.name : `pasted text (${side})`;
}

/** Both kinds go to the worker as a `File`: the worker reads every input the same way. */
export function inputToFile(input: Input, side: Side): File {
  return input.kind === 'file'
    ? input.file
    : new File([input.text], inputName(input, side), { type: 'text/plain;charset=utf-8' });
}

/**
 * What a file slot holds: a file and a text, and which of the two is used. Both are kept, so switching between
 * them loses nothing, and swapping A and B swaps everything.
 */
export interface SlotState {
  mode: Input['kind'];
  file: File | null;
  text: string;
}

/** Text first: pasting is the quickest way to compare; dropping a file switches the slot to File. */
export const EMPTY_SLOT: SlotState = { mode: 'text', file: null, text: '' };

/** The input a slot contributes; empty text counts as no input. */
export function slotInput(slot: SlotState): Input | null {
  if (slot.mode === 'file') {
    return slot.file ? { kind: 'file', file: slot.file } : null;
  }
  return slot.text === '' ? null : { kind: 'text', text: slot.text };
}

/** Same content: the same File object, or equal text. */
export function sameInput(x: Input | null, y: Input | null): boolean {
  if (!x || !y) {
    return false;
  }
  return x.kind === 'file' ? y.kind === 'file' && x.file === y.file : y.kind === 'text' && x.text === y.text;
}

/** Lines and size of a pasted text, for the slot's header. */
export function textInfo(text: string): string {
  let lines = 1;
  for (let at = text.indexOf('\n'); at >= 0; at = text.indexOf('\n', at + 1)) {
    lines++;
  }
  if (text.endsWith('\n')) {
    lines--;
  }
  return `${formatNumber(lines)} ${lines === 1 ? 'line' : 'lines'} · ${formatBytes(new Blob([text]).size)}`;
}
