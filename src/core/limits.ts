/**
 * Size limits per format - the one place they live (CLAUDE.md, "Limits & performance"). Set by measuring with
 * `npm run bench`, not by guessing; adjust them together with the benchmark results.
 *
 * - soft: above it the UI warns and asks before comparing
 * - hard: above it the format is not parsed; the files are only compared byte by byte (identical / where the
 *   first difference is), which works for any size
 */
const MiB = 1024 * 1024;

export const LIMITS = {
  text: { softBytes: 25 * MiB, hardBytes: 150 * MiB },
  /** canonical JSON / XML holds the whole document as a tree (pretty-printing streams and has no limit) */
  reformat: { canonicalBytes: 25 * MiB },
  /**
   * the structural comparison holds both trees, the changes and the change tree: ~40 bytes of heap per byte of
   * JSON, ~30 per byte of XML (bench:tree, 50 MiB per side ~1.9 / ~1.5 GiB). Larger files are compared as text,
   * with a note.
   */
  tree: { hardBytes: 60 * MiB },
} as const;
