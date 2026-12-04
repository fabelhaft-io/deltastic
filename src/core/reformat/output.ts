import { EOL, type SinkResult } from '../formats/text/lines.ts';

export type { SinkResult, TextSink } from '../formats/text/lines.ts';

export type Indent = 2 | 4 | 'tab';

export function indentUnit(indent: Indent): string {
  return indent === 'tab' ? '\t' : ' '.repeat(indent);
}

/** A syntax error found while reformatting, with its position in the decoded text (1-based). */
export class ReformatError extends Error {
  readonly line: number;
  readonly column: number;

  constructor(message: string, line: number, column: number) {
    super(`line ${line}, column ${column}: ${message}`);
    this.name = 'ReformatError';
    this.line = line;
    this.column = column;
  }
}

/**
 * Tracks line / column of the input across chunks cheaply: newlines are counted once per chunk, the position of
 * an error is computed only when one happens.
 */
export class InputPosition {
  private line = 1;
  /** column (0-based) at the start of the current chunk */
  private column = 0;
  private chunk = '';

  startChunk(chunk: string): void {
    this.chunk = chunk;
  }

  endChunk(): void {
    const last = this.chunk.lastIndexOf('\n');
    if (last < 0) {
      this.column += this.chunk.length;
      return;
    }
    for (let at = this.chunk.indexOf('\n'); at >= 0; at = this.chunk.indexOf('\n', at + 1)) {
      this.line++;
    }
    this.column = this.chunk.length - last - 1;
  }

  /** An error at `index` of the current chunk (or at the end of the input, after the last chunk). */
  error(message: string, index: number = this.chunk.length): ReformatError {
    let line = this.line;
    let column = this.column;
    const before = this.chunk.slice(0, index);
    const last = before.lastIndexOf('\n');
    if (last < 0) {
      column += before.length;
    } else {
      for (let at = before.indexOf('\n'); at >= 0; at = before.indexOf('\n', at + 1)) {
        line++;
      }
      column = before.length - last - 1;
    }
    return new ReformatError(message, line, column + 1);
  }
}

/**
 * Indentation stops growing at this depth: indenting every level would make deeply nested input grow
 * quadratically (100 000 nested arrays would need billions of spaces).
 */
export const MAX_INDENT_DEPTH = 100;

/**
 * Builds the output lines: text is written to the current line, `newline()` ends it. Text containing line breaks
 * (multi-line comments, raw XML text) is split, so every output line is a real line.
 */
export class LineWriter {
  private readonly lines: string[] = [];
  private parts: string[] = [];
  private open = false;
  private readonly unit: string;

  constructor(indent: Indent) {
    this.unit = indentUnit(indent);
  }

  get lineOpen(): boolean {
    return this.open;
  }

  /** Appends to the current line; a new line starts with `depth` indentation (at most {@link MAX_INDENT_DEPTH}). */
  write(text: string, depth: number): void {
    if (!this.open) {
      this.parts.push(this.unit.repeat(Math.min(MAX_INDENT_DEPTH, Math.max(0, depth))));
      this.open = true;
    }
    this.parts.push(text);
  }

  /** Replaces the last piece written to the open line (e.g. `<a>` becomes `<a/>`). */
  replaceLast(text: string): void {
    if (this.open && this.parts.length > 0) {
      this.parts[this.parts.length - 1] = text;
    }
  }

  newline(): void {
    if (!this.open) {
      return;
    }
    const line = this.parts.join('');
    this.parts = [];
    this.open = false;
    if (line.includes('\n') || line.includes('\r')) {
      for (const piece of line.split(/\r\n|\r|\n/)) {
        this.lines.push(piece);
      }
    } else {
      this.lines.push(line);
    }
  }

  result(): SinkResult {
    this.newline();
    return { lines: this.lines, eols: new Uint8Array(this.lines.length).fill(EOL.LF) };
  }
}
