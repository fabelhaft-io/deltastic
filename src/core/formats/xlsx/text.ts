import { EOL } from '../text/lines.ts';
import type { TextFile } from '../text/read.ts';
import type { Workbook } from './workbook.ts';

/**
 * A workbook as text, for "Compare: as text" (CLAUDE.md, "Excel"): per sheet a line `=== <name> ===`, then its
 * non-empty rows as tab-separated values (tabs, line breaks and backslashes in a value escaped as `\t`, `\n`,
 * `\\`), a blank line between sheets. Row numbers are left out, so an inserted row doesn't change every line.
 */
export function workbookText(workbook: Workbook): TextFile {
  const lines: string[] = [];
  workbook.sheets.forEach((sheet, i) => {
    if (i > 0) {
      lines.push('');
    }
    lines.push(`=== ${sheet.name} ===`);
    for (const row of sheet.rows) {
      lines.push(row.map(escapeValue).join('\t'));
    }
  });
  const eols = new Uint8Array(lines.length).fill(EOL.LF);
  return { encoding: 'utf-8', bom: false, lines, eols, sizeBytes: workbook.sizeBytes };
}

function escapeValue(value: string): string {
  return /[\t\n\r\\]/.test(value)
    ? value.replace(/[\t\n\r\\]/g, (c) => (c === '\t' ? '\\t' : c === '\n' ? '\\n' : c === '\r' ? '\\r' : '\\\\'))
    : value;
}
