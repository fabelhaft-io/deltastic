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
 * Receives the lines of a `LineSplitter` instead of keeping them. `pieced`: the line was longer than
 * `LinePieces.chars`, its start went to `LinePieces.onPiece` and `line` is only its last piece.
 */
export type LineCallback = (line: string, eol: EolCode, pieced: boolean) => void;

/** Where the pieces of very long lines go, and from how many characters on (see `LineSplitter`). */
export interface LinePieces {
  chars: number;
  onPiece: (piece: string) => void;
}

/**
 * Splits text into lines as it arrives in chunks: `\n`, `\r\n` and `\r` end a line, a `\r\n` split across two
 * chunks is recognized. Only the new chunk is scanned, so a single very long line costs O(n), not O(n²).
 *
 * With `onLine`, every line goes to it instead of being kept (`end` then returns no lines): the index mode reads
 * files that way, keeping only what it computes per line. With `pieces` as well, a line is never joined above
 * `pieces.chars` characters: from there on its pieces go to `pieces.onPiece` as they arrive (a single line can be
 * longer than the longest string a JavaScript engine allows).
 */
export class LineSplitter implements TextSink {
  private readonly onLine: LineCallback | null;
  private readonly pieces: LinePieces | null;
  private readonly lines: string[] = [];
  private readonly eols: number[] = [];
  /** pieces of the current, unfinished line */
  private carry: string[] = [];
  /** characters in `carry` */
  private carryChars = 0;
  /** the start of the current line already went to `pieces.onPiece` */
  private pieced = false;
  /** the previous chunk ended with `\r` - it may be the first half of `\r\n` */
  private pendingCR = false;

  constructor(onLine: LineCallback | null = null, pieces: LinePieces | null = null) {
    this.onLine = onLine;
    this.pieces = onLine ? pieces : null;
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
          this.keep(chunk.slice(start, i));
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
      this.keep(chunk.slice(start));
    }
  }

  /** Keeps a piece of the unfinished line - or passes it on, once the line is too long to be joined. */
  private keep(piece: string): void {
    this.carry.push(piece);
    this.carryChars += piece.length;
    if (this.pieces && (this.pieced || this.carryChars > this.pieces.chars)) {
      for (const kept of this.carry) {
        this.pieces.onPiece(kept);
      }
      this.carry = [];
      this.carryChars = 0;
      this.pieced = true;
    }
  }

  /** Finishes the last line and returns all lines with their line endings. */
  end(): SinkResult {
    if (this.pendingCR) {
      this.pendingCR = false;
      this.emit('', EOL.CR);
    }
    if (this.carry.length > 0 || this.pieced) {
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
      this.carryChars = 0;
    }
    if (this.onLine) {
      const pieced = this.pieced;
      this.pieced = false;
      this.onLine(line, eol, pieced);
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
