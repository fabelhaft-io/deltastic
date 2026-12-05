import { useState } from 'react';
import { FORMAT_NAMES, type TextFormat } from '../../core/formats/detect.ts';
import { LIMITS } from '../../core/limits.ts';
import type { CsvLayout } from '../../core/reformat/csv.ts';
import type { CsvInfo, ReformatInfo } from '../../core/reformat/prepare.ts';
import type { WorkerClient } from '../../worker/client.ts';
import type { DeltasticRequests } from '../../worker/protocol.ts';
import { messageOf } from './requests.ts';
import { saveBlob } from '../download.ts';
import { formatBytes } from '../format.ts';

interface ReformatNoticeProps {
  client: WorkerClient<DeltasticRequests>;
  info: ReformatInfo;
  names: { a: string; b: string };
}

/** What Reformat did (or why not), with the formatted text of each side to download. */
export function ReformatNotice({ client, info, names }: ReformatNoticeProps) {
  const [error, setError] = useState<string | null>(null);
  const { detected, format, applied, reason } = info;

  if (info.error) {
    return (
      <div className="reformat-notice problem" role="status" data-testid="reformat-notice">
        <p>{info.error.message}. Both sides are compared as plain text.</p>
      </div>
    );
  }

  if (applied === 'off' || !format) {
    const formatA = detected.a && FORMAT_NAMES[detected.a];
    const formatB = detected.b && FORMAT_NAMES[detected.b];
    let hint: string | null = null;
    if (reason === 'workbook') {
      hint =
        'Excel workbooks, compared as text: every sheet as tab-separated rows under a line "=== sheet name ===". Choose "by structure" to compare the sheets as tables.';
    } else if (reason === 'not-minified' && format === 'csv') {
      hint =
        'Both sides are CSV with one record per line, so they are compared as they are. Choose "pretty-print" under Reformat to align the columns or show one field per line.';
    } else if (reason === 'not-minified' && format) {
      hint = `Both sides are ${FORMAT_NAMES[format]} and readable as written, so they are compared line by line as they are. Choose "pretty-print" or "canonical" under Reformat to compare them formatted.`;
    } else if (reason === 'too-large' && format) {
      hint = `Both sides are ${FORMAT_NAMES[format]}, but larger than ${formatBytes(LIMITS.reformat.prettyBytes)}: too large to reformat in the browser, so they are compared line by line as they are.`;
    } else if (reason === 'formats-differ' && formatA && formatB) {
      hint = `A is ${formatA}, B is ${formatB}: compared as plain text.`;
    }
    return hint ? (
      <p className="reformat-notice hint" data-testid="reformat-notice">
        {hint}
      </p>
    ) : null;
  }

  const download = (side: 'a' | 'b') => {
    setError(null);
    client
      .request('formatted', { side })
      .then((blob) => saveBlob(blob, formattedName(names[side], side.toUpperCase(), extensionOf(format, info.csv))))
      .catch((reasonThrown: unknown) => setError(messageOf(reasonThrown)));
  };

  return (
    <div className="reformat-notice" role="status" data-testid="reformat-notice">
      <p>
        <strong>{title(info, format)}</strong>
        {because(info)}{' '}
        {applied === 'canonical'
          ? 'Keys and attributes are sorted, numbers, strings and quotes written one way; line numbers refer to the formatted text.'
          : 'Line numbers refer to the formatted text.'}{' '}
        <span className="downloads">
          <button type="button" className="link" onClick={() => download('a')}>
            Download formatted A
          </button>{' '}
          ·{' '}
          <button type="button" className="link" onClick={() => download('b')}>
            Download formatted B
          </button>
        </span>
      </p>
      {info.notes.length > 0 && (
        <ul>
          {info.notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      )}
      {error && <p className="error">{error}</p>}
    </div>
  );
}

const CSV_LAYOUTS: Record<CsvLayout, string> = {
  records: 'one record per line',
  aligned: 'aligned columns',
  fields: 'one field per line',
};

function title(info: ReformatInfo, format: TextFormat): string {
  if (format === 'csv') {
    return `Normalized CSV (${CSV_LAYOUTS[info.csv?.layout ?? 'records']})`;
  }
  return `${info.applied === 'canonical' ? 'Canonical' : 'Pretty-printed'} ${FORMAT_NAMES[format]}`;
}

/** Why it reformatted (auto mode), and for CSV the delimiters if they differ: the rest of the first sentence. */
function because(info: ReformatInfo): string {
  const { minified, csv, reason } = info;
  const who = minified.a && minified.b ? 'both sides' : minified.a ? 'A' : 'B';
  const reasons: string[] = [];
  if (reason === 'minified') {
    reasons.push(
      csv
        ? `${who === 'both sides' ? 'both sides have' : `${who} has`} line breaks inside fields`
        : `${who === 'both sides' ? 'both sides look' : `${who} looks`} minified`,
    );
  }
  if (csv && csv.delimiters.a !== csv.delimiters.b) {
    reasons.push(
      `A is separated by ${delimiterName(csv.delimiters.a)}, B by ${delimiterName(csv.delimiters.b)}; both are written with ${delimiterName(csv.output)}`,
    );
  }
  return reasons.length > 0 ? ` - ${reasons.join('; ')}.` : '.';
}

function delimiterName(delimiter: string): string {
  return delimiter === '\t' ? 'tabs' : `"${delimiter}"`;
}

const EXTENSIONS: Record<TextFormat, string> = { json: 'json', json5: 'json5', xml: 'xml', csv: 'csv' };

function extensionOf(format: TextFormat, csv: CsvInfo | null): string {
  return format === 'csv' && csv?.output === '\t' ? 'tsv' : EXTENSIONS[format];
}

/** `data.min.json` -> `data.min.formatted.json`; pasted text -> `formatted-A.json`. */
function formattedName(name: string, side: string, extension: string): string {
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || !/^[A-Za-z0-9]+$/.test(name.slice(dot + 1))) {
    return `formatted-${side}.${extension}`;
  }
  return `${name.slice(0, dot)}.formatted${name.slice(dot)}`;
}
