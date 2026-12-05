import { detectFormat, type TextFormat } from '../core/formats/detect.ts';
import { isWorkbookName } from '../core/formats/xlsx/workbook.ts';
import { LIMITS } from '../core/limits.ts';
import { formatBytes } from './format.ts';
import type { CompareSettings } from './useComparison.ts';

interface Sized {
  name: string;
  size: number;
}

/**
 * The warning before comparing large files, or null if they are small enough (or too large for anything but the
 * byte comparison, which needs no warning). It says whether they have to fit into memory: tables and trees always
 * do, reformatted text too; plain text above `LIMITS.text.indexBytes` is compared from an index of its lines. The
 * page only knows the names - the worker also detects JSON, XML and CSV by content - so where the names don't
 * decide it, the warning says both.
 */
export function largeWarning(a: Sized, b: Sized, settings: CompareSettings): string | null {
  const largest = Math.max(a.size, b.size);
  // Excel files are compressed: they need more work per byte
  const limits = isWorkbookName(a.name) || isWorkbookName(b.name) ? LIMITS.xlsx : LIMITS.text;
  if (largest <= limits.softBytes || largest > limits.hardBytes) {
    return null;
  }
  const start = `These files are large (${formatBytes(a.size)} and ${formatBytes(b.size)}). Comparing them may take a while`;
  const memory = `${start} and needs a lot of memory.`;
  if (limits === LIMITS.xlsx || largest <= LIMITS.text.indexBytes) {
    return memory;
  }
  const { structure, reformat } = settings;
  // from the extension only (or the format chosen under Reformat, which the structure follows too); null: not
  // known from the name - the content may still say JSON, XML or CSV
  const formatOf = (name: string): TextFormat | null =>
    reformat.format !== 'auto' ? reformat.format : detectFormat(name, '');
  const formatA = formatOf(a.name);
  const formatB = formatOf(b.name);
  const json = (format: TextFormat | null) => format === 'json' || format === 'json5';
  const tree = (format: TextFormat | null) => json(format) || format === 'xml';
  // JSON5 reads JSON too
  const sameFormat = formatA !== null && (formatA === formatB || (json(formatA) && json(formatB)));
  if (structure.enabled && formatA === 'csv' && formatB === 'csv' && largest <= LIMITS.table.hardBytes) {
    return memory;
  }
  if (structure.enabled && sameFormat && tree(formatA) && largest <= LIMITS.tree.hardBytes) {
    return memory;
  }
  if (
    (reformat.mode === 'pretty' || reformat.mode === 'canonical') &&
    sameFormat &&
    largest <= LIMITS.reformat.prettyBytes
  ) {
    return memory;
  }
  // what may still happen, depending on the content: with both formats known from the names, the structure is
  // decided above, and Reformat (auto) only depends on whether the files look minified
  const known = formatA !== null && formatB !== null;
  const byStructure = structure.enabled && !known && largest <= Math.max(LIMITS.tree.hardBytes, LIMITS.table.hardBytes);
  const reformatted = reformat.mode !== 'off' && (!known || sameFormat) && largest <= LIMITS.reformat.prettyBytes;
  if (!byStructure && !reformatted) {
    return `${start}; they are compared from an index of their lines, so they never have to fit into memory.`;
  }
  return (
    `${start}. As plain text they are compared from an index of their lines and never have to fit into memory; ` +
    'compared by structure or reformatted, they need a lot of memory.'
  );
}
