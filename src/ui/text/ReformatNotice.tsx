import { useState } from 'react';
import { FORMAT_NAMES, type TextFormat } from '../../core/formats/detect.ts';
import type { ReformatInfo } from '../../core/reformat/prepare.ts';
import type { WorkerClient } from '../../worker/client.ts';
import type { DeltasticRequests } from '../../worker/protocol.ts';
import { messageOf } from './requests.ts';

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
    if (reason === 'not-minified' && format) {
      hint = `Both sides are ${FORMAT_NAMES[format]} and readable as written, so they are compared line by line as they are. Choose "pretty-print" or "canonical" under Reformat to compare them formatted.`;
    } else if (reason === 'formats-differ' && formatA && formatB) {
      hint = `A is ${formatA}, B is ${formatB}: compared as plain text.`;
    }
    return hint ? (
      <p className="reformat-notice hint" data-testid="reformat-notice">
        {hint}
      </p>
    ) : null;
  }

  const minified = info.minified.a && info.minified.b ? 'both sides look' : info.minified.a ? 'A looks' : 'B looks';
  const download = (side: 'a' | 'b') => {
    setError(null);
    client
      .request('formatted', { side })
      .then((blob) => saveBlob(blob, formattedName(names[side], side.toUpperCase(), format)))
      .catch((reasonThrown: unknown) => setError(messageOf(reasonThrown)));
  };

  return (
    <div className="reformat-notice" role="status" data-testid="reformat-notice">
      <p>
        <strong>
          {applied === 'canonical' ? 'Canonical' : 'Pretty-printed'} {FORMAT_NAMES[format]}
        </strong>
        {reason === 'minified' ? ` - ${minified} minified.` : '.'}{' '}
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

const EXTENSIONS: Record<TextFormat, string> = { json: 'json', json5: 'json5', xml: 'xml' };

/** `data.min.json` -> `data.min.formatted.json`; pasted text -> `formatted-A.json`. */
function formattedName(name: string, side: string, format: TextFormat): string {
  const extension = EXTENSIONS[format];
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || !/^[A-Za-z0-9]+$/.test(name.slice(dot + 1))) {
    return `formatted-${side}.${extension}`;
  }
  return `${name.slice(0, dot)}.formatted${name.slice(dot)}`;
}

/** Saves a blob the browser's way - a download, nothing leaves the machine. */
function saveBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  // the download has started from the URL by then
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
