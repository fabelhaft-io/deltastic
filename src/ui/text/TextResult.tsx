import { BytesCheck } from '../BytesCheck.tsx';
import type { TextSideInfo, TextSummary } from '../../core/diff/text/compare.ts';
import type { ReformatInfo } from '../../core/reformat/prepare.ts';
import type { WorkerClient } from '../../worker/client.ts';
import type { DeltasticRequests } from '../../worker/protocol.ts';
import { formatBytes, formatNumber } from '../format.ts';
import { ReformatNotice } from './ReformatNotice.tsx';
import { TextDiffView } from './TextDiffView.tsx';

interface TextResultProps {
  client: WorkerClient<DeltasticRequests>;
  summary: TextSummary;
  reformat: ReformatInfo;
  /** the files are JSON, but could not be compared by structure */
  structureError?: string | null;
  names: { a: string; b: string };
  /** whether the files are the same byte for byte */
  identicalBytes: boolean;
}

export function TextResult({
  client,
  summary,
  reformat,
  structureError = null,
  names,
  identicalBytes,
}: TextResultProps) {
  return (
    <section className="text-result" aria-label="Result">
      <Summary summary={summary} names={names} identicalBytes={identicalBytes} />
      {structureError && (
        <div className="reformat-notice problem" data-testid="structure-error">
          <p>Compared as text: {structureError}.</p>
        </div>
      )}
      <ReformatNotice client={client} info={reformat} names={names} />
      <TextDiffView client={client} summary={summary} />
    </section>
  );
}

function Summary({
  summary,
  names,
  identicalBytes,
}: {
  summary: TextSummary;
  names: { a: string; b: string };
  identicalBytes: boolean;
}) {
  const { stats, options } = summary;
  const optionsActive = options.whitespace !== 'exact' || options.ignoreCase;
  return (
    <div className="summary" data-testid="summary">
      <p className="stats">
        {stats.changes === 0 ? (
          <span className="identical">No differences{optionsActive ? ' (with the current options)' : ''}.</span>
        ) : (
          <>
            <span className="stat removed">−{formatNumber(stats.removed)} removed</span>
            <span className="stat added">+{formatNumber(stats.added)} added</span>
            <span className="stat modified">~{formatNumber(stats.modified)} modified</span>
            <span className="stat">
              in {formatNumber(stats.changes)} {stats.changes === 1 ? 'change' : 'changes'}
            </span>
          </>
        )}
      </p>
      <dl className="sides">
        <Side label="A" name={names.a} info={summary.a} />
        <Side label="B" name={names.b} info={summary.b} />
      </dl>
      <BytesCheck identical={identicalBytes} />
      <Notices summary={summary} />
    </div>
  );
}

function Side({ label, name, info }: { label: string; name: string; info: TextSideInfo }) {
  return (
    <>
      <dt>{label}</dt>
      <dd>
        <span className="name">{name}</span> · {formatNumber(info.lines)} {info.lines === 1 ? 'line' : 'lines'} ·{' '}
        {formatBytes(info.sizeBytes)} · {encodingName(info)} ·{' '}
        {info.lineEndings === 'none' ? 'no line breaks' : info.lineEndings}
      </dd>
    </>
  );
}

function encodingName(info: TextSideInfo): string {
  const name = { 'utf-8': 'UTF-8', 'utf-16le': 'UTF-16 LE', 'utf-16be': 'UTF-16 BE', 'windows-1252': 'Windows-1252' }[
    info.encoding
  ];
  return info.bom && info.encoding === 'utf-8' ? `${name} with BOM` : name;
}

/**
 * Differences that are not line changes (encoding, BOM, line endings, final newline), simplified regions, and how
 * large files were compared.
 */
function Notices({ summary }: { summary: TextSummary }) {
  const { a, b, options } = summary;
  const notices: string[] = [];
  if (a.encoding !== b.encoding || a.bom !== b.bom) {
    notices.push(
      `The encodings differ (A: ${encodingName(a)}, B: ${encodingName(b)}). The comparison uses the decoded text.`,
    );
  }
  if (a.lineEndings !== b.lineEndings && a.lineEndings !== 'none' && b.lineEndings !== 'none') {
    notices.push(
      `The line endings differ (A: ${a.lineEndings}, B: ${b.lineEndings})${
        options.ignoreLineEndings ? ' - ignored, see the compare options.' : '.'
      }`,
    );
  }
  if (a.finalNewline !== b.finalNewline && a.lines > 0 && b.lines > 0) {
    notices.push(
      `${a.finalNewline ? 'B' : 'A'} has no line break at the end${options.ignoreLineEndings ? ' (ignored).' : '.'}`,
    );
  }
  if (!summary.exact) {
    notices.push(
      'Some regions differ too much to be compared line by line in reasonable time; they are shown as replaced as a whole.',
    );
  }
  if (summary.indexed) {
    notices.push(
      'Large files: compared from an index of their lines, so they never have to fit into memory. The lines shown are read from the files as you scroll; a search reads both files again.',
    );
  }
  if (notices.length === 0) {
    return null;
  }
  return (
    <ul className="notices">
      {notices.map((notice) => (
        <li key={notice}>{notice}</li>
      ))}
    </ul>
  );
}
