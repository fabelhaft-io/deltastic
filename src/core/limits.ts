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
} as const;
