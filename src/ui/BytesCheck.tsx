/**
 * Below the sides of a result: whether the files are the same byte for byte, as a check - the options, Reformat
 * and the comparison by structure can hide differences (or show none where the bytes differ).
 */
export function BytesCheck({ identical }: { identical: boolean }) {
  return (
    <p className="bytes-check" data-testid="bytes-check">
      {identical ? 'Bytes do match' : 'Bytes do not match'}
    </p>
  );
}
