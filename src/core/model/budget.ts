/**
 * What a structural comparison may hold (`LIMITS.tree`): its memory depends on the number of values in both trees
 * and the number of changes, not on bytes. The parsers take one unit per value, the diff `changeUnits` per change;
 * when the budget runs out they throw a `BudgetError`, and the files are compared as text instead.
 */
export class TreeBudget {
  readonly limit: number;
  /** what a change costs in memory, measured against a value */
  readonly changeUnits: number;
  /** what is left; the parsers set it back when they start over (another encoding) */
  remaining: number;

  constructor(limit: number, changeUnits: number) {
    this.limit = limit;
    this.changeUnits = changeUnits;
    this.remaining = limit;
  }

  /** For `count` values read; throws a `BudgetError` once the budget is used up. */
  takeValues(count: number): void {
    this.remaining -= count;
    if (this.remaining < 0) {
      throw new BudgetError('values', this.limit);
    }
  }

  /** For a change found; throws a `BudgetError` once the budget is used up. */
  takeChange(): void {
    this.remaining -= this.changeUnits;
    if (this.remaining < 0) {
      throw new BudgetError('changes', this.limit);
    }
  }
}

/** The budget ran out: while reading (`values`) or while diffing (`changes`). */
export class BudgetError extends Error {
  readonly what: 'values' | 'changes';
  readonly limit: number;

  constructor(what: 'values' | 'changes', limit: number) {
    super(`structural comparison over budget (${what}, ${limit} units)`);
    this.name = 'BudgetError';
    this.what = what;
    this.limit = limit;
  }
}
