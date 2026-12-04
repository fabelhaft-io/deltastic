import { detectDelimiter } from '../reformat/csv.ts';
import { sniff, SNIFF_BYTES } from './text/read.ts';

/** The structured text formats Reformat knows. `csv` includes TSV and other delimiters. */
export type TextFormat = 'json' | 'json5' | 'xml' | 'csv';

export const FORMAT_NAMES: Record<TextFormat, string> = { json: 'JSON', json5: 'JSON5', xml: 'XML', csv: 'CSV' };

/** How much of the start of a file detection looks at. */
export const HEAD_BYTES = 64 * 1024;

const EXTENSIONS: Record<string, TextFormat | null> = {
  json: 'json',
  geojson: 'json',
  webmanifest: 'json',
  har: 'json',
  json5: 'json5',
  jsonc: 'json5',
  // one JSON document per line: already line-based, reformatting would merge them into nonsense
  jsonl: null,
  ndjson: null,
  xml: 'xml',
  xsd: 'xml',
  xsl: 'xml',
  xslt: 'xml',
  svg: 'xml',
  xhtml: 'xml',
  plist: 'xml',
  wsdl: 'xml',
  rss: 'xml',
  atom: 'xml',
  kml: 'xml',
  gpx: 'xml',
  xlf: 'xml',
  xliff: 'xml',
  resx: 'xml',
  csproj: 'xml',
  pom: 'xml',
  onix: 'xml',
  csv: 'csv',
  tsv: 'csv',
  tab: 'csv',
};

/**
 * The format of a file, from its extension if it has a known one, else from its first characters (`{` / `[` for
 * JSON, `<` and a tag for XML) or, for CSV, a delimiter that splits the first lines into the same number of fields.
 * `null`: plain text.
 */
export function detectFormat(name: string, head: string): TextFormat | null {
  const extension = /\.([A-Za-z0-9]+)$/.exec(name)?.[1]?.toLowerCase();
  if (extension !== undefined && extension in EXTENSIONS) {
    return EXTENSIONS[extension] ?? null;
  }
  return sniffFormat(head);
}

function sniffFormat(head: string): TextFormat | null {
  const start = skipComments(head);
  if (start.startsWith('{')) {
    return 'json';
  }
  // `[` alone could also be an INI section: JSON needs a value after it
  if (/^\[\s*(?:[[{"\]\d-]|(?:true|false|null)\s*[,\]])/.test(start)) {
    return 'json';
  }
  if (/^<(?:\?xml|!--|!DOCTYPE|[A-Za-z_])/.test(start) && !/^<(?:!DOCTYPE\s+html|html)[\s>]/i.test(start)) {
    return 'xml';
  }
  // CSV only with a few lines to judge by: one line of "a, b" is just text
  if (countLines(head, 3) >= 3 && detectDelimiter(head) !== null) {
    return 'csv';
  }
  return null;
}

function countLines(text: string, max: number): number {
  let lines = 0;
  for (let at = text.indexOf('\n'); at >= 0 && lines < max; at = text.indexOf('\n', at + 1)) {
    lines++;
  }
  return lines;
}

/** Skips leading whitespace and JS comments (JSON5 / JSONC files may start with one). */
function skipComments(text: string): string {
  let rest = text.trimStart();
  for (;;) {
    if (rest.startsWith('//')) {
      const end = rest.indexOf('\n');
      rest = end < 0 ? '' : rest.slice(end + 1).trimStart();
    } else if (rest.startsWith('/*')) {
      const end = rest.indexOf('*/');
      rest = end < 0 ? '' : rest.slice(end + 2).trimStart();
    } else {
      return rest;
    }
  }
}

/**
 * Whether a structured file looks minified, i.e. unreadable line by line: its first line is very long, or it is
 * one line of more than a short snippet.
 */
export function looksMinified(head: string): boolean {
  const text = head.trimEnd();
  const firstBreak = text.indexOf('\n');
  if (firstBreak < 0) {
    return text.length > 80;
  }
  return firstBreak > 1000;
}

/** The decoded start of a file for detection, or null for a binary file. */
export async function readHead(blob: Blob): Promise<string | null> {
  const bytes = new Uint8Array(await blob.slice(0, HEAD_BYTES).arrayBuffer());
  const sniffed = sniff(bytes.subarray(0, SNIFF_BYTES));
  if (sniffed.binary) {
    return null;
  }
  // not fatal: a cut multi-byte character at the end, or windows-1252, is fine for detection
  return new TextDecoder(sniffed.encoding ?? 'utf-8').decode(bytes);
}
