import { JsonArray, JsonObject, JsonScalar, type JsonNode, type ScalarKind } from '../../model/tree.ts';
import type { TreeBudget } from '../../model/budget.ts';
import type { TaskContext } from '../../model/task.ts';
import {
  canonicalScalar,
  createJsonTokenReader,
  decodeString,
  type Role,
  type TokenKind,
} from '../../reformat/json.ts';
import type { SinkResult } from '../text/lines.ts';
import { StringPool } from '../pool.ts';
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
  /** keys and short values once, and no views into the input (see `StringPool`) */
  private readonly pool = new StringPool();
  private readonly budget: TreeBudget | null;

  constructor(budget: TreeBudget | null) {
    this.budget = budget;
  }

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
        this.key = this.pool.key(kind === 'string' ? decodeString(text) : text);
        return;
      case 'value':
        // strings are re-encoded by canonicalScalar (fresh); numbers can be built from slices of the input
        this.attach(
          new JsonScalar(scalarKind(kind, text), this.pool.value(canonicalScalar(kind, text), kind === 'string')),
        );
        return;
      default:
    }
  }

  finish(): void {}

  result(): SinkResult {
    return { lines: [], eols: new Uint8Array(0) };
  }

  private attach(node: JsonNode): void {
    this.nodes++;
    this.budget?.takeValues(1);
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
 * Parses a JSON / JSON5 file. Throws a `ReformatError` (with line and column) on a syntax error, a `BudgetError`
 * once it has taken all of `budget` (one unit per value); returns null for a binary file.
 */
export async function readJsonTree(
  blob: Blob,
  ctx: TaskContext,
  phase: string,
  budget: TreeBudget | null = null,
): Promise<JsonDocument | null> {
  const remaining = budget?.remaining ?? 0;
  let builder = new TreeBuilder(budget);
  const result = await readText(blob, ctx, phase, undefined, () => {
    // a fresh builder per attempt: readText decodes again if UTF-8 fails
    if (budget) {
      budget.remaining = remaining;
    }
    builder = new TreeBuilder(budget);
    return createJsonTokenReader(builder);
  });
  if (result.kind === 'binary') {
    return null;
  }
  return { root: builder.root, nodes: builder.nodes, sizeBytes: blob.size, encoding: result.file.encoding };
}

/** For tests and small inputs: parses a string synchronously. */
export function parseJson(text: string): JsonNode | null {
  const builder = new TreeBuilder(null);
  const reader = createJsonTokenReader(builder);
  reader.push(text);
  reader.end();
  return builder.root;
}
