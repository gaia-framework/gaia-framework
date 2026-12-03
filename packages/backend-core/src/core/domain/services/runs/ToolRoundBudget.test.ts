import assert from 'node:assert/strict';
import { ToolRoundBudget } from './ToolRoundBudget.js';

describe('ToolRoundBudget', () => {
  it('admits exactly the configured rounds and reports a nonretryable limit', () => {
    const budget = new ToolRoundBudget(2);

    assert.equal(budget.remaining, 2);
    budget.consume();

    assert.equal(budget.remaining, 1);
    budget.consume();

    assert.equal(budget.remaining, 0);

    assert.equal(budget.consumed, 2);
    assert.throws(() => budget.consume(), {
      code: 'tool_round_limit_exceeded',
      retryable: false,
    });
    assert.equal(budget.consumed, 2);
  });

  it('supports hundreds of rounds when explicitly unlimited', () => {
    const budget = new ToolRoundBudget(null);

    for (let round = 0; round < 500; round += 1) {
      budget.consume();
    }

    assert.equal(budget.consumed, 500);
    assert.equal(budget.remaining, Number.POSITIVE_INFINITY);
  });

  it('does not reset a restored budget', () => {
    const budget = new ToolRoundBudget(10, 9);

    assert.equal(budget.remaining, 1);

    budget.consume();

    assert.throws(() => budget.consume(), { code: 'tool_round_limit_exceeded' });
  });

  it('clamps restored exhausted budgets to zero remaining', () => {
    const budget = new ToolRoundBudget(2, 5);

    assert.equal(budget.remaining, 0);
    assert.throws(() => budget.consume(), { code: 'tool_round_limit_exceeded' });
  });

  it('rejects ambiguous or invalid limits', () => {
    for (const maximum of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.throws(() => new ToolRoundBudget(maximum));
    }

    assert.throws(() => new ToolRoundBudget(10, -1));
  });
});
