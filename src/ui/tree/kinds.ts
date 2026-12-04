import type { TreeChangeKind } from '../../core/diff/tree/diff.ts';

/** The sign of each kind of change, in the tree, the change list and the summary. */
export const SIGNS: Record<TreeChangeKind, string> = { added: '+', removed: '−', changed: '~', moved: '↕' };
