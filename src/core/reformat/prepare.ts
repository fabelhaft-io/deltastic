import { detectFormat, FORMAT_NAMES, looksMinified, readHead, type TextFormat } from '../formats/detect.ts';
import { readText, type TextFile } from '../formats/text/read.ts';
import { LIMITS } from '../limits.ts';
import type { TaskContext } from '../model/task.ts';
import { createJsonFormatter } from './json.ts';
import { ReformatError, type Indent, type TextSink } from './output.ts';
import { createXmlFormatter } from './xml.ts';

/**
 * - `auto`: pretty-print if a side looks minified, else compare the text as it is
 * - `pretty`: re-indent, one value / element per line, everything else as written
 * - `canonical`: pretty plus normalized: keys / attributes sorted, numbers, strings and quotes unified
 */
export type ReformatMode = 'auto' | 'off' | 'pretty' | 'canonical';

/** The same settings apply to both sides, so both are formatted alike. */
export interface ReformatSettings {
  /** `auto`: detected from the file names and contents */
  format: 'auto' | TextFormat;
  mode: ReformatMode;
  indent: Indent;
  /** XML: one attribute per line for elements with more than one */
  attributesPerLine: boolean;
}

export const DEFAULT_REFORMAT_SETTINGS: ReformatSettings = {
  format: 'auto',
  mode: 'auto',
  indent: 2,
  attributesPerLine: false,
};

/**
 * - `off`: switched off
 * - `chosen`: pretty / canonical was chosen
 * - `minified`: auto, a side looks minified
 * - `not-minified`: auto, both sides are readable as they are
 * - `no-format`: neither side has a structured format
 * - `formats-differ`: the sides have different formats
 * - `error`: a side has a syntax error, both are compared as plain text
 */
export type ReformatReason = 'off' | 'chosen' | 'minified' | 'not-minified' | 'no-format' | 'formats-differ' | 'error';

/** What Reformat did, for the summary. */
export interface ReformatInfo {
  /** detected per side; null: plain text */
  detected: { a: TextFormat | null; b: TextFormat | null };
  /** per side: looks minified (judged from the start of the file) */
  minified: { a: boolean; b: boolean };
  /** the format both sides were read as (also set if not applied, for the notice) */
  format: TextFormat | null;
  applied: 'off' | 'pretty' | 'canonical';
  reason: ReformatReason;
  notes: string[];
  error: { side: 'A' | 'B'; message: string } | null;
}

export type PreparedText = { kind: 'text'; a: TextFile; b: TextFile; reformat: ReformatInfo } | { kind: 'binary' };

interface Plan {
  format: TextFormat | null;
  applied: ReformatInfo['applied'];
  reason: ReformatReason;
  notes: string[];
}

/** Decides whether and how both sides are reformatted. */
export function planReformat(
  settings: ReformatSettings,
  detected: { a: TextFormat | null; b: TextFormat | null },
  minified: { a: boolean; b: boolean },
  largestBytes: number,
): Plan {
  const format = settings.format !== 'auto' ? settings.format : commonFormat(detected.a, detected.b);
  const off = (reason: ReformatReason): Plan => ({ format, applied: 'off', reason, notes: [] });
  if (settings.mode === 'off') {
    return off('off');
  }
  if (!format) {
    return off(detected.a || detected.b ? 'formats-differ' : 'no-format');
  }
  if (settings.mode === 'auto') {
    return minified.a || minified.b
      ? { format, applied: 'pretty', reason: 'minified', notes: [] }
      : off('not-minified');
  }
  if (settings.mode === 'canonical' && largestBytes > LIMITS.reformat.canonicalBytes) {
    return {
      format,
      applied: 'pretty',
      reason: 'chosen',
      notes: [
        `Canonical form needs the whole document in memory; files above ${LIMITS.reformat.canonicalBytes / (1024 * 1024)} MB are only pretty-printed.`,
      ],
    };
  }
  return { format, applied: settings.mode, reason: 'chosen', notes: [] };
}

function commonFormat(a: TextFormat | null, b: TextFormat | null): TextFormat | null {
  if (a === b) {
    return a;
  }
  // JSON5 reads JSON too
  if ((a === 'json' && b === 'json5') || (a === 'json5' && b === 'json')) {
    return 'json5';
  }
  return null;
}

export function createFormatter(
  format: TextFormat,
  mode: 'pretty' | 'canonical',
  settings: ReformatSettings,
): TextSink {
  return format === 'xml'
    ? createXmlFormatter({ mode, indent: settings.indent, attributesPerLine: settings.attributesPerLine })
    : createJsonFormatter(mode, settings.indent);
}

/**
 * Reads both sides for the text diff, reformatted as the settings and the files say. If a side has a syntax
 * error, both are read as plain text and the error is reported: comparing a formatted side with a raw one would
 * show everything as changed.
 */
export async function readForComparison(
  a: Blob,
  b: Blob,
  names: { a: string; b: string },
  settings: ReformatSettings,
  ctx: TaskContext,
): Promise<PreparedText> {
  const headA = await readHead(a);
  const headB = headA === null ? null : await readHead(b);
  if (headA === null || headB === null) {
    return { kind: 'binary' };
  }
  let detectedA = detectFormat(names.a, headA);
  let detectedB = detectFormat(names.b, headB);
  // an empty side takes the other's format: "everything added" reads better formatted
  if (headA.trim() === '') {
    detectedA = detectedB;
  } else if (headB.trim() === '') {
    detectedB = detectedA;
  }
  const detected = { a: detectedA, b: detectedB };
  const minified = { a: looksMinified(headA), b: looksMinified(headB) };
  const plan = planReformat(settings, detected, minified, Math.max(a.size, b.size));
  const { format, applied } = plan;

  let error: ReformatInfo['error'] = null;
  if (format && applied !== 'off') {
    const sink = () => createFormatter(format, applied, settings);
    const sideNotes = (side: string, notes: string[]) => notes.map((note) => `${side}: ${note}`);
    let side: 'A' | 'B' = 'A';
    try {
      const textA = await readText(a, ctx, 'format A', undefined, sink);
      side = 'B';
      const textB = await readText(b, ctx, 'format B', undefined, sink);
      if (textA.kind === 'binary' || textB.kind === 'binary') {
        return { kind: 'binary' };
      }
      return {
        kind: 'text',
        a: textA.file,
        b: textB.file,
        reformat: {
          detected,
          minified,
          ...plan,
          notes: [...plan.notes, ...sideNotes('A', textA.notes), ...sideNotes('B', textB.notes)],
          error,
        },
      };
    } catch (thrown) {
      if (!(thrown instanceof ReformatError)) {
        throw thrown;
      }
      error = { side, message: `${side} is not valid ${FORMAT_NAMES[format]} (${thrown.message})` };
    }
  }

  const textA = await readText(a, ctx, 'read A');
  const textB = textA.kind === 'text' ? await readText(b, ctx, 'read B') : null;
  if (textA.kind === 'binary' || !textB || textB.kind === 'binary') {
    return { kind: 'binary' };
  }
  return {
    kind: 'text',
    a: textA.file,
    b: textB.file,
    reformat: error
      ? { detected, minified, format, applied: 'off', reason: 'error', notes: [], error }
      : { detected, minified, ...plan, error: null },
  };
}

/** A side's lines as a file (LF line breaks), for "Download formatted". */
export function linesToBlob(lines: string[]): Blob {
  const parts: string[] = [];
  const batch = 10_000;
  for (let i = 0; i < lines.length; i += batch) {
    parts.push(`${lines.slice(i, i + batch).join('\n')}\n`);
  }
  return new Blob(parts, { type: 'text/plain;charset=utf-8' });
}
