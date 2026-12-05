/**
 * Size limits per format - the one place they live (CLAUDE.md, "Limits & performance"). Set by measuring with
 * `npm run bench`, not by guessing; adjust them together with the benchmark results.
 *
 * - soft: above it the UI warns and asks before comparing
 * - hard: above it the format is not parsed; the files are only compared byte by byte (identical / where the
 *   first difference is), which works for any size
 *
 * The limits are in decimal megabytes (1 MB = 1,000,000 bytes), the unit the UI shows (`formatBytes`) and file
 * managers on most systems use. The measurements below are in MiB / GiB (1,048,576 / 1,073,741,824 bytes) where
 * they were taken that way (bench output, heap sizes); the rounded limits leave room for the ~5 % difference.
 */
const MB = 1_000_000;

export const LIMITS = {
  /**
   * - index: above it a file is compared in index mode - per line only offset, line ending and hash are kept, the
   *   lines shown are read back from the file (bench: 2 x 200 MiB ~5.5 s, peak ~190 MiB; in memory a file takes
   *   about two bytes per byte)
   * - hard: two 1 GiB files in Chromium: ~21 s and a ~400 MiB peak (long lines), ~36 s and a ~3 GB peak for
   *   20 M short lines each with 20 % changed. The index keeps offsets as Uint32: never above 4 GiB (1.25 GB is
   *   far below).
   */
  text: { softBytes: 25 * MB, indexBytes: 50 * MB, hardBytes: 1250 * MB },
  /**
   * canonical JSON / XML holds the whole document as a tree; pretty-printing streams, but its output lines are held
   * in memory (no index mode for them): larger files are compared as they are
   */
  reformat: { canonicalBytes: 25 * MB, prettyBytes: 150 * MB },
  /**
   * the structural comparison holds both trees, the changes and the change tree. Its memory follows the number of
   * values far more than bytes (Node: ~100-145 bytes of heap per value, ~750 per change with its view), so it has a
   * budget (`TreeBudget`) for both files together: one unit per value, `changeUnits` per change. A real 264 MB file
   * of 9.2 M values against a changed copy (18.4 M values) took ~20-26 s in Chromium, peak ~2.3 GB. Above
   * `hardBytes` a file is not read as a tree at all. Over either, the files are compared as text, with a note.
   */
  tree: { hardBytes: 400 * MB, budget: 22_000_000, changeUnits: 5 },
  /**
   * the table comparison holds both tables (one string per cell), the merged rows and, once asked for, the patterns:
   * ~13 bytes of heap per byte of CSV (bench:table, 50 MiB per side ~670 MiB)
   */
  table: { hardBytes: 100 * MB },
  /**
   * Excel: the size of each `.xlsx` file, and what the parts of both may unpack to in all (the real limit - sheet
   * XML is ~20 times larger than the file). The comparison keeps ~1.2 bytes of heap per unpacked byte and reads
   * ~20 MiB of sheet XML per second (bench:xlsx, 400k rows per side: 256 MiB unpacked, ~290 MiB heap, ~13 s).
   * 500 MB is about 800k rows of six columns in all: ~600 MiB heap, ~25 s. Soft: a 10 MB file takes ~10 s.
   */
  xlsx: { softBytes: 10 * MB, hardBytes: 50 * MB, unpackBytes: 500 * MB },
} as const;
