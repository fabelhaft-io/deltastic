import type { BytesComparison } from '../../core/diff/bytes.ts';
import { LIMITS } from '../../core/limits.ts';
import { formatBytes, formatNumber } from '../format.ts';

/** Result of a byte-by-byte comparison: for binary files, and for files above the hard size limit. */
export function BytesResult({
  reason,
  bytes,
  problem,
}: {
  reason: 'binary' | 'too-large';
  bytes: BytesComparison;
  /** says more than `reason` */
  problem: string | null;
}) {
  const why =
    problem ??
    (reason === 'binary'
      ? 'At least one file is binary, so it was compared byte by byte.'
      : `At least one file is larger than ${formatBytes(LIMITS.text.hardBytes)}, too large to compare line by line in ` +
        'the browser - it was compared byte by byte.');
  return (
    <>
      <p className="note">{why}</p>
      {bytes.identical ? (
        <p className="result identical">The files are identical ({formatBytes(bytes.sizeA)}).</p>
      ) : (
        <p className="result different">
          {/* byte 1 is the first byte; the offset counts from 0, as in hex editors */}
          The files differ: first difference at byte {formatNumber((bytes.firstDifferenceAt ?? 0) + 1)} (offset{' '}
          {formatNumber(bytes.firstDifferenceAt ?? 0)}); A: {formatBytes(bytes.sizeA)}, B: {formatBytes(bytes.sizeB)}.
        </p>
      )}
    </>
  );
}
