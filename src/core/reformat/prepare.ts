import { detectFormat, FORMAT_NAMES, looksMinified, readHead, type TextFormat } from '../formats/detect.ts';
import { readText, type TextFile } from '../formats/text/read.ts';
import { LIMITS } from '../limits.ts';
import type { TaskContext } from '../model/task.ts';
import { alignLines, createCsvFormatter, detectDelimiter, scanCsv, type CsvFormatter, type CsvLayout } from './csv.ts';
import { createJsonFormatter } from './json.ts';
import { ReformatError, type Indent, type TextSink } from './output.ts';
import { createXmlFormatter } from './xml.ts';

/**
 * - `auto`: pretty-print if a side looks minified (CSV: has line breaks inside fields, or the sides use different
 *   delimiters), else compare the text as it is
 * - `pretty`: re-indent, one value / element / record per line, everything else as written
 * - `canonical`: pretty plus normalized: keys / attributes sorted, numbers, strings and quotes unified (CSV: the
 *   same as pretty)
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
  /** CSV: one record per line, aligned columns, or one field per line */
  csvLayout: CsvLayout;
}

export const DEFAULT_REFORMAT_SETTINGS: ReformatSettings = {
  format: 'auto',
  mode: 'auto',
  indent: 2,
  attributesPerLine: false,
  csvLayout: 'records',
};

/**
 * - `off`: switched off
 * - `chosen`: pretty / canonical was chosen
 * - `minified`: auto, a side looks minified (CSV: has line breaks inside fields)
 * - `delimiters`: auto, the CSV sides use different delimiters
 * - `not-minified`: auto, both sides are readable as they are
 * - `no-format`: neither side has a structured format
 * - `formats-differ`: the sides have different formats
 * - `error`: a side has a syntax error, both are compared as plain text
 * - `workbook`: Excel workbooks, compared as text: their sheets as tab-separated values
 * - `too-large`: it would apply, but the files are larger than `LIMITS.reformat.prettyBytes`
 */
export type ReformatReason =
  | 'off'
  | 'chosen'
  | 'minified'
  | 'delimiters'
  | 'not-minified'
  | 'no-format'
  | 'formats-differ'
  | 'error'
  | 'workbook'
  | 'too-large';

export interface CsvInfo {
  /** detected per side (`,` if none was found) */
  delimiters: { a: string; b: string };
  /** written for both sides: A's delimiter */
  output: string;
  /** the layout applied (`aligned` falls back to `records` above the size limit) */
  layout: CsvLayout;
}

/** What Reformat did, for the summary. */
export interface ReformatInfo {
  /** detected per side; null: plain text */
  detected: { a: TextFormat | null; b: TextFormat | null };
  /** per side: looks minified, judged from the start of the file (CSV: line breaks inside fields) */
  minified: { a: boolean; b: boolean };
  /** the format both sides were read as (also set if not applied, for the notice) */
  format: TextFormat | null;
  applied: 'off' | 'pretty' | 'canonical';
  reason: ReformatReason;
  notes: string[];
  error: { side: 'A' | 'B'; message: string } | null;
  /** set for CSV */
  csv: CsvInfo | null;
}

/** `indexed`: too large to hold in memory, nothing reformatted - compare the files in index mode. */
export type PreparedText =
  | { kind: 'text'; a: TextFile; b: TextFile; reformat: ReformatInfo }
  | { kind: 'indexed'; reformat: ReformatInfo }
  | { kind: 'binary' };

interface Plan {
  format: TextFormat | null;
  applied: ReformatInfo['applied'];
  reason: ReformatReason;
  notes: string[];
  csvLayout: CsvLayout;
}

/** In decimal megabytes, like every size the UI shows. */
const LIMIT_MB = LIMITS.reformat.canonicalBytes / 1_000_000;

/**
 * Decides whether and how both sides are reformatted. `delimitersDiffer`: both sides are CSV with different
 * delimiters - normalizing them is the only way to compare them line by line.
 */
export function planReformat(
  settings: ReformatSettings,
  detected: { a: TextFormat | null; b: TextFormat | null },
  minified: { a: boolean; b: boolean },
  largestBytes: number,
  delimitersDiffer = false,
): Plan {
  const format = settings.format !== 'auto' ? settings.format : commonFormat(detected.a, detected.b);
  const notes: string[] = [];
  let csvLayout = settings.csvLayout;
  const off = (reason: ReformatReason): Plan => ({ format, applied: 'off', reason, notes: [], csvLayout });
  if (settings.mode === 'off') {
    return off('off');
  }
  if (!format) {
    return off(detected.a || detected.b ? 'formats-differ' : 'no-format');
  }
  let applied: 'pretty' | 'canonical';
  let reason: ReformatReason;
  if (settings.mode === 'auto') {
    if (minified.a || minified.b) {
      reason = 'minified';
    } else if (format === 'csv' && delimitersDiffer) {
      reason = 'delimiters';
    } else {
      return off('not-minified');
    }
    applied = 'pretty';
  } else {
    applied = settings.mode;
    reason = 'chosen';
  }
  if (format === 'csv') {
    if (applied === 'canonical') {
      applied = 'pretty';
      notes.push('CSV has no canonical form beyond the normalized one: rows are never sorted.');
    }
    if (csvLayout === 'aligned' && largestBytes > LIMITS.reformat.canonicalBytes) {
      csvLayout = 'records';
      notes.push(`Aligned columns need all records in memory; files above ${LIMIT_MB} MB get one record per line.`);
    }
  } else if (applied === 'canonical' && largestBytes > LIMITS.reformat.canonicalBytes) {
    applied = 'pretty';
    notes.push(
      `Canonical form needs the whole document in memory; files above ${LIMIT_MB} MB are only pretty-printed.`,
    );
  }
  if (largestBytes > LIMITS.reformat.prettyBytes) {
    return off('too-large');
  }
  return { format, applied, reason, notes, csvLayout };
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
  format: Exclude<TextFormat, 'csv'>,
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
  const emptyA = headA.trim() === '';
  const emptyB = headB.trim() === '';
  if (emptyA) {
    detectedA = detectedB;
  } else if (emptyB) {
    detectedB = detectedA;
  }
  const detected = { a: detectedA, b: detectedB };
  const settingsFormat = settings.format === 'auto' ? commonFormat(detectedA, detectedB) : settings.format;

  let csv: CsvInfo | null = null;
  let minified = { a: looksMinified(headA), b: looksMinified(headB) };
  if (settingsFormat === 'csv') {
    const delimiterA = detectDelimiter(headA);
    const delimiterB = detectDelimiter(headB);
    const fallback = delimiterA ?? delimiterB ?? ',';
    // an empty side has no delimiter of its own
    const delimiters = { a: emptyA ? fallback : (delimiterA ?? ','), b: emptyB ? fallback : (delimiterB ?? ',') };
    csv = { delimiters, output: delimiters.a, layout: settings.csvLayout };
    minified = {
      a: scanCsv(headA, delimiters.a, 1000).quotedBreak,
      b: scanCsv(headB, delimiters.b, 1000).quotedBreak,
    };
  }
  const plan = planReformat(
    settings,
    detected,
    minified,
    Math.max(a.size, b.size),
    csv !== null && csv.delimiters.a !== csv.delimiters.b,
  );
  const { format, applied, csvLayout } = plan;
  if (csv) {
    csv.layout = csvLayout;
  }
  const info = { detected, minified, csv };
  if (applied === 'off' && Math.max(a.size, b.size) > LIMITS.text.indexBytes) {
    return { kind: 'indexed', reformat: { ...info, ...withoutLayout(plan), error: null } };
  }

  let error: ReformatInfo['error'] = null;
  if (format && applied !== 'off') {
    // per side the last CSV sink made: readText makes a new one if its UTF-8 attempt fails
    const csvSinks: { a?: CsvFormatter; b?: CsvFormatter } = {};
    const sinkFor = (side: 'a' | 'b') => (): TextSink => {
      if (format !== 'csv') {
        return createFormatter(format, applied, settings);
      }
      const sink = createCsvFormatter({
        delimiter: csv?.delimiters[side] ?? ',',
        output: csv?.output ?? ',',
        layout: csvLayout,
        indent: settings.indent,
      });
      csvSinks[side] = sink;
      return sink;
    };
    let side: 'A' | 'B' = 'A';
    try {
      const textA = await readText(a, ctx, 'format A', undefined, sinkFor('a'));
      side = 'B';
      const textB = await readText(b, ctx, 'format B', undefined, sinkFor('b'));
      if (textA.kind === 'binary' || textB.kind === 'binary') {
        return { kind: 'binary' };
      }
      if (format === 'csv' && csvLayout === 'aligned') {
        const widths = commonWidths([csvSinks.a, csvSinks.b]);
        alignLines(textA.file.lines, widths, csv?.output ?? ',');
        alignLines(textB.file.lines, widths, csv?.output ?? ',');
      }
      return {
        kind: 'text',
        a: textA.file,
        b: textB.file,
        reformat: {
          ...info,
          ...withoutLayout(plan),
          notes: [...plan.notes, ...mergeNotes(textA.notes, textB.notes)],
          error,
        },
      };
    } catch (thrown) {
      if (!(thrown instanceof ReformatError)) {
        throw thrown;
      }
      error = { side, message: `${side} is not valid ${FORMAT_NAMES[format]} (${thrown.message})` };
      // compared as they are: above the index limit that means index mode, not both files in memory
      if (Math.max(a.size, b.size) > LIMITS.text.indexBytes) {
        return { kind: 'indexed', reformat: { ...info, format, applied: 'off', reason: 'error', notes: [], error } };
      }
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
      ? { ...info, format, applied: 'off', reason: 'error', notes: [], error }
      : { ...info, ...withoutLayout(plan), error: null },
  };
}

/** The formatters' notes: once if both sides say the same, else with the side. */
export function mergeNotes(a: string[], b: string[]): string[] {
  return [
    ...a.map((note) => (b.includes(note) ? note : `A: ${note}`)),
    ...b.filter((note) => !a.includes(note)).map((note) => `B: ${note}`),
  ];
}

function withoutLayout({ format, applied, reason, notes }: Plan) {
  return { format, applied, reason, notes };
}

/** The widest field per column over both sides, so equal records stay equal lines. */
function commonWidths(sinks: Array<CsvFormatter | undefined>): number[] {
  const widths: number[] = [];
  for (const sink of sinks) {
    sink?.widths.forEach((width, column) => {
      widths[column] = Math.max(widths[column] ?? 0, width);
    });
  }
  return widths;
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
