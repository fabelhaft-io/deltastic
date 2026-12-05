import { JsonArray, JsonObject, JsonScalar, type JsonNode, type ScalarKind } from '../../model/tree.ts';
import type { TaskContext } from '../../model/task.ts';
import {
  canonicalScalar,
  createJsonTokenReader,
  decodeString,
  type Role,
  type TokenKind,
} from '../../reformat/json.ts';
import type { SinkResult } from '../text/lines.ts';
import { readText, type TextEncoding } from '../text/read.ts';

/**
 * JSON / JSON5 -> Tree, with the lexer and grammar of Reformat (`core/reformat/json.ts`): streaming, lossless
 * (numbers stay exact decimal strings), no recursion. JSON and JSON5 give the same tree for the same data, so they
 * compare with each other; comments are dropped.
 */

export interface JsonDocument {
  /** null for an empty document */
  root: JsonNode | null;
  /** number of nodes, for progress */
  nodes: number;
  sizeBytes: number;
  encoding: TextEncoding;
}

class TreeBuilder {
  root: JsonNode | null = null;
  nodes = 0;
  private readonly stack: Array<JsonObject | JsonArray> = [];
  private key = '';
  /**
   * Every distinct key once, as a flat copy. Records repeat the same keys thousands of times, and a key read from
   * the input is a slice of the chunk it came from: V8 keeps slices of 13+ characters as views into their parent,
   * so each key would keep a whole chunk of the file alive (a 264 MB file of records: -16 % heap, -37 % process
   * memory).
   */
  private readonly keys = new Map<string, string>();

  token(role: Role, kind: TokenKind, text: string): void {
    switch (role) {
      case 'open': {
        const node = kind === '{' ? new JsonObject() : new JsonArray();
        this.attach(node);
        this.stack.push(node);
        return;
      }
      case 'close':
        this.stack.pop();
        return;
      case 'key':
        this.key = this.intern(kind === 'string' ? decodeString(text) : text);
        return;
      case 'value':
        this.attach(new JsonScalar(scalarKind(kind, text), canonicalScalar(kind, text)));
        return;
      default:
    }
  }

  private intern(key: string): string {
    let interned = this.keys.get(key);
    if (interned === undefined) {
      // a copy, not the slice: JSON round trip is the one portable way to force a flat string
      interned = JSON.parse(JSON.stringify(key)) as string;
      this.keys.set(interned, interned);
    }
    return interned;
  }

  finish(): void {}

  result(): SinkResult {
    return { lines: [], eols: new Uint8Array(0) };
  }

  private attach(node: JsonNode): void {
    this.nodes++;
    const parent = this.stack[this.stack.length - 1];
    if (!parent) {
      this.root = node;
    } else if (parent.type === 'object') {
      parent.keys.push(this.key);
      parent.values.push(node);
    } else {
      parent.items.push(node);
    }
  }
}

function scalarKind(kind: TokenKind, text: string): ScalarKind {
  if (kind === 'string') {
    return 'string';
  }
  if (kind === 'number') {
    return 'number';
  }
  if (text === 'true' || text === 'false') {
    return 'boolean';
  }
  // Infinity, NaN (JSON5)
  return text === 'null' ? 'null' : 'number';
}

/**
 * Parses a JSON / JSON5 file. Throws a `ReformatError` (with line and column) on a syntax error; returns null for
 * a binary file.
 */
export async function readJsonTree(blob: Blob, ctx: TaskContext, phase: string): Promise<JsonDocument | null> {
  let builder = new TreeBuilder();
  const result = await readText(blob, ctx, phase, undefined, () => {
    // a fresh builder per attempt: readText decodes again if UTF-8 fails
    builder = new TreeBuilder();
    return createJsonTokenReader(builder);
  });
  if (result.kind === 'binary') {
    return null;
  }
  return { root: builder.root, nodes: builder.nodes, sizeBytes: blob.size, encoding: result.file.encoding };
}

/** For tests and small inputs: parses a string synchronously. */
export function parseJson(text: string): JsonNode | null {
  const builder = new TreeBuilder();
  const reader = createJsonTokenReader(builder);
  reader.push(text);
  reader.end();
  return builder.root;
}
