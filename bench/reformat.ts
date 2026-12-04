/**
 * Reformat benchmark: time and memory of reading a minified JSON / XML file (pretty and canonical) or a CSV file
 * with quoted line breaks (each layout) with the formatter as the sink. Node, not a browser: a lower bound for
 * time, a rough guide for memory.
 *
 *   npm run bench:reformat              10 and 50 MiB
 *   npm run bench:reformat -- 25 100    these sizes (MiB)
 */
import type { TextFormat } from '../src/core/formats/detect.ts';
import { readText } from '../src/core/formats/text/read.ts';
import { immediateContext } from '../src/core/model/task.ts';
import { alignLines, createCsvFormatter, type CsvFormatter, type CsvLayout } from '../src/core/reformat/csv.ts';
import type { TextSink } from '../src/core/reformat/output.ts';
import { createFormatter, DEFAULT_REFORMAT_SETTINGS } from '../src/core/reformat/prepare.ts';

const MiB = 1024 * 1024;

/** About `size` bytes of records: one minified JSON / XML document, or CSV with a quoted line break per record. */
function generate(format: TextFormat, size: number): Blob {
  const parts: string[] = [];
  let bytes = 0;
  parts.push(
    format === 'xml'
      ? '<?xml version="1.0"?><records>'
      : format === 'csv'
        ? 'id;kind;name;price;note\n'
        : '{"records":[',
  );
  for (let i = 0; bytes < size; i++) {
    const price = (i * 1.25).toFixed(2);
    const record =
      format === 'xml'
        ? `<record id="${i}" kind="k${i % 7}"><name>record number ${i}</name><price>${price}</price><tags><tag>a</tag><tag>b</tag></tags></record>`
        : format === 'csv'
          ? `${i};k${i % 7};record number ${i};${price.replace('.', ',')};"first line\nsecond ""line"""\n`
          : `${i > 0 ? ',' : ''}{"id":${i},"kind":"k${i % 7}","name":"record number ${i}","price":${price},"tags":["a","b"],"active":${i % 2 === 0}}`;
    parts.push(record);
    bytes += record.length;
  }
  parts.push(format === 'xml' ? '</records>' : format === 'csv' ? '' : ']}');
  // one part: a Blob of millions of parts reads slowly
  return new Blob([parts.join('')]);
}

function retainedMiB(): number {
  globalThis.gc?.();
  globalThis.gc?.();
  return process.memoryUsage().heapUsed / MiB;
}

interface Variant {
  format: TextFormat;
  label: string;
  sink: () => TextSink;
}

const VARIANTS: Variant[] = [
  ...(['json', 'xml'] as const).flatMap((format) =>
    (['pretty', 'canonical'] as const).map((mode) => ({
      format,
      label: mode,
      sink: () => createFormatter(format, mode, DEFAULT_REFORMAT_SETTINGS),
    })),
  ),
  ...(['records', 'aligned', 'fields'] as CsvLayout[]).map((layout) => ({
    format: 'csv' as const,
    label: layout,
    sink: () => createCsvFormatter({ delimiter: ';', output: ';', layout, indent: 2 }),
  })),
];

/** One run in a function of its own: its locals (the lines) are freed when it returns. */
async function measure(variant: Variant, size: number) {
  const blob = generate(variant.format, size);
  const before = retainedMiB();
  const start = performance.now();
  let sink: TextSink | null = null;
  const result = await readText(blob, immediateContext(), 'format', undefined, () => (sink = variant.sink()));
  if (variant.label === 'aligned' && result.kind === 'text' && sink) {
    alignLines(result.file.lines, (sink as CsvFormatter).widths, ';');
  }
  const seconds = (performance.now() - start) / 1000;
  // measured while `result` is still in use
  const heap = retainedMiB() - before;
  return { seconds, heap, lines: result.kind === 'text' ? result.file.lines.length : 0 };
}

const sizes = process.argv
  .slice(2)
  .map(Number)
  .filter((n) => n > 0);
console.log('format  variant    size     lines       time    heap (lines kept)');
for (const sizeMiB of sizes.length > 0 ? sizes : [10, 50]) {
  for (const variant of VARIANTS) {
    const { seconds, heap, lines } = await measure(variant, sizeMiB * MiB);
    console.log(
      `${variant.format.padEnd(6)}  ${variant.label.padEnd(9)}  ${`${sizeMiB} MiB`.padStart(7)}  ${String(lines).padStart(9)}  ${`${seconds.toFixed(1)} s`.padStart(8)}  ${`${heap.toFixed(0)} MiB`.padStart(9)}`,
    );
  }
}
