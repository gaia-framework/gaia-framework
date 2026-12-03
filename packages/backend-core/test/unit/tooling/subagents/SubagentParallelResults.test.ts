import assert from 'node:assert/strict';
import { assertParallelChildResult, assertParallelParentResult } from '../../../acceptance/providers/support/SubagentParallelResults.ts';

const frame = (value: unknown) => `<subagent_result>${JSON.stringify(value)}</subagent_result>`;

describe('Live parallel acceptance exact-result validation', () => {
  it('accepts visible progress followed by one exact final assignment result', () => {
    assert.equal(assertParallelChildResult(`Working: 385\n${frame({ marker: 'test-worker-01', n: 10, total: 385 })}`, 'test'), 1);
  });

  it('rejects a wrong final total even when progress contains the correct total', () => {
    assert.throws(() => assertParallelChildResult(`Progress total: 385\n${frame({ marker: 'test-worker-01', n: 10, total: 3850 })}`, 'test'));
  });

  it('rejects mismatched markers and assignment ranges', () => {
    assert.throws(() => assertParallelChildResult(frame({ marker: 'other-worker-01', n: 10, total: 385 }), 'test'));
    assert.throws(() => assertParallelChildResult(frame({ marker: 'test-worker-01', n: 20, total: 385 }), 'test'));
  });

  it('rejects missing, malformed and competing final blocks', () => {
    for (const text of ['total 385', '<subagent_result>{</subagent_result>', `${frame({})}${frame({})}`]) {
      assert.throws(() => assertParallelChildResult(text, 'test'));
    }
  });

  it('accepts a complete parent result regardless of table ordering', () => {
    const totals = expectedTotals().reverse();

    assert.doesNotThrow(() => assertParallelParentResult(frame({ marker: 'test', totals }), 'test'));
  });

  it('rejects duplicated assignments and an incorrect reported parent total', () => {
    const wrong = expectedTotals();

    wrong[0].total = 3850;
    assert.throws(() => assertParallelParentResult(frame({ marker: 'test', totals: wrong }), 'test'));
    const duplicate = expectedTotals();

    duplicate[9] = duplicate[0];
    assert.throws(() => assertParallelParentResult(frame({ marker: 'test', totals: duplicate }), 'test'));
  });
});

function expectedTotals() {
  return Array.from({ length: 10 }, (_, index) => {
    const n = (index + 1) * 10;

    return { n, total: n * (n + 1) * (2 * n + 1) / 6 };
  });
}
