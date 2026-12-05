/** Line ending of one line. The last line of a file without a final newline has `NONE`. */
export const EOL = { NONE: 0, LF: 1, CRLF: 2, CR: 3 } as const;
export type EolCode = (typeof EOL)[keyof typeof EOL];

export const EOL_NAMES: Record<EolCode, string> = { 0: 'none', 1: 'LF', 2: 'CRLF', 3: 'CR' };

/** What a `TextSink` produces: the lines, their line endings and, from a formatter, notes for the user. */
export interface SinkResult {
  lines: string[];
  eols: Uint8Array;
  notes?: string[];
}

/** Receives decoded text chunk by chunk and turns it into lines: the `LineSplitter`, or a formatter (Reformat). */
export interface TextSink {
  push(chunk: string): void;
  end(): SinkResult;
}

/**
 * Splits text into lines as it arrives in chunks: `\n`, `\r\n` and `\r` end a line, a `\r\n` split across two
 * chunks is recognized. Only the new chunk is scanned, so a single very long line costs O(n), not O(n²).
 *
 * With `onLine`, every line goes to it instead of being kept (`end` then returns no lines): the index mode reads
 * files that way, keeping only what it computes per line.
 */
export class LineSplitter implements TextSink {
  private readonly onLine: ((line: string, eol: EolCode) => void) | null;
  private readonly lines: string[] = [];
  private readonly eols: number[] = [];
  /** pieces of the current, unfinished line */
  private carry: string[] = [];
  /** the previous chunk ended with `\r` - it may be the first half of `\r\n` */
  private pendingCR = false;

  constructor(onLine: ((line: string, eol: EolCode) => void) | null = null) {
    this.onLine = onLine;
  }

  push(chunk: string): void {
    if (chunk.length === 0) {
      return;
    }
    let start = 0;
    if (this.pendingCR) {
      this.pendingCR = false;
      if (chunk.charCodeAt(0) === 10) {
        this.emit('', EOL.CRLF);
        start = 1;
      } else {
        this.emit('', EOL.CR);
      }
    }
    const length = chunk.length;
    for (let i = start; i < length; i++) {
      const c = chunk.charCodeAt(i);
      if (c === 10) {
        this.emit(chunk.slice(start, i), EOL.LF);
        start = i + 1;
      } else if (c === 13) {
        if (i + 1 === length) {
          this.carry.push(chunk.slice(start, i));
          this.pendingCR = true;
          return;
        }
        if (chunk.charCodeAt(i + 1) === 10) {
          this.emit(chunk.slice(start, i), EOL.CRLF);
          i++;
        } else {
          this.emit(chunk.slice(start, i), EOL.CR);
        }
        start = i + 1;
      }
    }
    if (start < length) {
      this.carry.push(chunk.slice(start));
    }
  }

  /** Finishes the last line and returns all lines with their line endings. */
  end(): SinkResult {
    if (this.pendingCR) {
      this.pendingCR = false;
      this.emit('', EOL.CR);
    }
    if (this.carry.length > 0) {
      this.emit('', EOL.NONE);
    }
    return { lines: this.lines, eols: Uint8Array.from(this.eols) };
  }

  private emit(tail: string, eol: EolCode): void {
    let line = tail;
    if (this.carry.length > 0) {
      this.carry.push(tail);
      line = this.carry.join('');
      this.carry = [];
    }
    if (this.onLine) {
      this.onLine(line, eol);
      return;
    }
    this.lines.push(line);
    this.eols.push(eol);
  }
}

/** Convenience for tests and small inputs. */
export function splitLines(text: string): { lines: string[]; eols: Uint8Array } {
  const splitter = new LineSplitter();
  splitter.push(text);
  return splitter.end();
}
