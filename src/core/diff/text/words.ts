import { immediateContext } from '../../model/task.ts';
import { diffSequences } from '../sequence.ts';
import type { TextDiffOptions } from './compare.ts';

export interface WordPart {
  text: string;
  changed: boolean;
}

/** Longer lines are marked as changed as a whole - a word diff of a minified file is noise (see Reformat). */
export const WORD_DIFF_MAX_CHARS = 10_000;

/** Below this share of unchanged characters, two lines are unrelated: mark them as a whole instead of confetti. */
const MIN_SIMILARITY = 0.3;

const TOKEN = /[\p{L}\p{N}_]+|\s+|[^\p{L}\p{N}_\s]/gu;
const SPACE = /^\s+$/u;

/**
 * Word-level diff of two changed lines (words, whitespace runs and single punctuation characters as tokens).
 * Returns `null` if the lines are too long or too different for a useful word diff.
 */
export async function diffWords(
  lineA: string,
  lineB: string,
  options: TextDiffOptions,
): Promise<{ a: WordPart[]; b: WordPart[] } | null> {
  if (lineA.length > WORD_DIFF_MAX_CHARS || lineB.length > WORD_DIFF_MAX_CHARS) {
    return null;
  }
  const tokensA = lineA.match(TOKEN) ?? [];
  const tokensB = lineB.match(TOKEN) ?? [];

  // whitespace is compared or left out like in the line comparison (`normalizeLine`): `all` leaves out every
  // whitespace run, `trailing` only the one at the end of the line - inner whitespace counts as it is
  const ids = new Map<string, number>();
  const keyOf = (token: string, last: boolean): string | null => {
    if (SPACE.test(token)) {
      if (options.whitespace === 'all' || (options.whitespace === 'trailing' && last)) {
        return null;
      }
      return token;
    }
    return options.ignoreCase ? token.toLowerCase() : token;
  };
  const sequence = (tokens: string[]) => {
    const positions: number[] = [];
    const sequenceIds: number[] = [];
    tokens.forEach((token, index) => {
      const key = keyOf(token, index === tokens.length - 1);
      if (key === null) {
        return;
      }
      let id = ids.get(key);
      if (id === undefined) {
        id = ids.size;
        ids.set(key, id);
      }
      positions.push(index);
      sequenceIds.push(id);
    });
    return { positions, sequenceIds };
  };
  const seqA = sequence(tokensA);
  const seqB = sequence(tokensB);

  const { blocks } = await diffSequences(seqA.sequenceIds, seqB.sequenceIds, immediateContext(), {
    workLimit: 1_000_000,
  });

  // tokens left out of the comparison (ignored whitespace) count as unchanged
  const changedA = new Array<boolean>(tokensA.length).fill(false);
  const changedB = new Array<boolean>(tokensB.length).fill(false);
  for (const block of blocks) {
    if (block.kind === 'equal') {
      continue;
    }
    for (let i = block.aStart; i < block.aEnd; i++) {
      changedA[seqA.positions[i] as number] = true;
    }
    for (let i = block.bStart; i < block.bEnd; i++) {
      changedB[seqB.positions[i] as number] = true;
    }
  }

  const unchanged =
    tokensA.reduce((sum, token, i) => sum + (changedA[i] ? 0 : token.length), 0) +
    tokensB.reduce((sum, token, i) => sum + (changedB[i] ? 0 : token.length), 0);
  const length = lineA.length + lineB.length;
  if (length > 0 && unchanged / length < MIN_SIMILARITY) {
    return null;
  }
  return { a: toParts(tokensA, changedA), b: toParts(tokensB, changedB) };
}

function toParts(tokens: string[], changed: boolean[]): WordPart[] {
  const parts: WordPart[] = [];
  tokens.forEach((token, i) => {
    const flag = changed[i] as boolean;
    const last = parts[parts.length - 1];
    if (last && last.changed === flag) {
      last.text += token;
    } else {
      parts.push({ text: token, changed: flag });
    }
  });
  return parts;
}
