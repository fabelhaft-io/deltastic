/**
 * Reformat benchmark: time and memory of reading a minified JSON / XML file with the formatter as the sink,
 * pretty and canonical. Node, not a browser: a lower bound for time, a rough guide for memory.
 *
 *   npm run bench:reformat              10 and 50 MiB
 *   npm run bench:reformat -- 25 100    these sizes (MiB)
 */
import { readText } from '../src/core/formats/text/read.ts';
import { immediateContext } from '../src/core/model/task.ts';
import { createFormatter, DEFAULT_REFORMAT_SETTINGS } from '../src/core/reformat/prepare.ts';
import type { TextFormat } from '../src/core/formats/detect.ts';

const MiB = 1024 * 1024;

/** One minified document of about `size` bytes: an array of records, as JSON or XML. */
function generate(format: TextFormat, size: number): Blob {
  const parts: string[] = [];
  let bytes = 0;
  parts.push(format === 'xml' ? '<?xml version="1.0"?><records>' : '{"records":[');
  for (let i = 0; bytes < size; i++) {
    const record =
      format === 'xml'
        ? `<record id="${i}" kind="k${i % 7}"><name>record number ${i}</name><price>${(i * 1.25).toFixed(2)}</price><tags><tag>a</tag><tag>b</tag></tags></record>`
        : `${i > 0 ? ',' : ''}{"id":${i},"kind":"k${i % 7}","name":"record number ${i}","price":${(i * 1.25).toFixed(2)},"tags":["a","b"],"active":${i % 2 === 0}}`;
    parts.push(record);
    bytes += record.length;
  }
  parts.push(format === 'xml' ? '</records>' : ']}');
  // one part: a Blob of millions of parts reads slowly
  return new Blob([parts.join('')]);
}

function retainedMiB(): number {
  globalThis.gc?.();
  globalThis.gc?.();
  return process.memoryUsage().heapUsed / MiB;
}

/** One run in a function of its own: its locals (the lines) are freed when it returns. */
async function measure(format: TextFormat, mode: 'pretty' | 'canonical', size: number) {
  const blob = generate(format, size);
  const before = retainedMiB();
  const start = performance.now();
  const result = await readText(blob, immediateContext(), 'format', undefined, () =>
    createFormatter(format, mode, DEFAULT_REFORMAT_SETTINGS),
  );
  const seconds = (performance.now() - start) / 1000;
  // measured while `result` is still in use
  const heap = retainedMiB() - before;
  return { seconds, heap, lines: result.kind === 'text' ? result.file.lines.length : 0 };
}

const sizes = process.argv
  .slice(2)
  .map(Number)
  .filter((n) => n > 0);
console.log('format  mode       size     lines       time    heap (lines kept)');
for (const sizeMiB of sizes.length > 0 ? sizes : [10, 50]) {
  for (const format of ['json', 'xml'] as const) {
    for (const mode of ['pretty', 'canonical'] as const) {
      const { seconds, heap, lines } = await measure(format, mode, sizeMiB * MiB);
      console.log(
        `${format.padEnd(6)}  ${mode.padEnd(9)}  ${`${sizeMiB} MiB`.padStart(7)}  ${String(lines).padStart(9)}  ${`${seconds.toFixed(1)} s`.padStart(8)}  ${`${heap.toFixed(0)} MiB`.padStart(9)}`,
      );
    }
  }
}
