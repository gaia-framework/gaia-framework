import assert from 'node:assert/strict';
import { RunContextManager } from '../../../src/core/application/services/runs/RunContextManager.js';
import type { RunContextAdapter } from '../../../src/core/domain/ports/ai/llm/RunContextAdapter.js';
import { RunContextManagementError } from '../../../src/core/domain/errors/RunContextManagementError.js';
import { RunContextContentUnsupportedError } from '../../../src/core/domain/errors/RunContextContentUnsupportedError.js';
import { SubagentStateError } from '../../../src/core/domain/models/subagents/Subagent.js';
import { OperationCancelledError } from '../../../src/core/domain/errors/OperationCancelledError.js';

describe('RunContextManager', () => {
  const manager = new RunContextManager();

  it('preserves uncountable content only with the explicit compatibility policy', async () => {
    const input = ['media reference', 'text'];
    const unsupported = adapter({
      countTokens: async () => { throw new RunContextContentUnsupportedError(); },
      compact: async () => { throw new Error('Uncountable content must not be compacted'); },
    });

    await assert.rejects(manager.prepare(input, { mode: 'auto' }, unsupported), RunContextContentUnsupportedError);
    await assert.rejects(manager.prepare(input, { mode: 'auto', unsupportedContent: 'pause' }, unsupported), RunContextContentUnsupportedError);
    const result = await manager.prepare(input, { mode: 'auto', unsupportedContent: 'preserve' }, unsupported);

    assert.deepEqual(result, { items: input, compacted: false, countingSkipped: 'unsupported_content' });
    assert.notEqual(result.items, input);
  });

  it('still compacts countable input with compatibility enabled', async () => {
    const result = await manager.prepare(['a'.repeat(700)], { mode: 'auto', unsupportedContent: 'preserve' }, adapter());

    assert.equal(result.compacted, true);
    assert.equal(result.countingSkipped, undefined);
  });

  it('does not hide provider failures or missing capabilities behind compatibility', async () => {
    const settings = { mode: 'auto' as const, unsupportedContent: 'preserve' as const };

    await assert.rejects(manager.prepare(['a'], settings), RunContextManagementError);
    for (const error of [new RunContextManagementError('unsupported'), new Error('rate limit'), new Error('authentication')]) {
      await assert.rejects(manager.prepare(['a'], settings, adapter({ countTokens: async () => { throw error; } })), RunContextManagementError);
    }
    await assert.rejects(manager.prepare(['a'], settings, adapter({ contextWindowTokens: undefined })), RunContextManagementError);
  });

  it('does not accept uncountable compacted output or skip cancellation checks', async () => {
    const settings = { mode: 'auto' as const, unsupportedContent: 'preserve' as const };
    let calls = 0;

    await assert.rejects(manager.prepare(['a'], settings, adapter({ countTokens: async () => {
      if (calls++ === 0) return 700;
      throw new RunContextContentUnsupportedError();
    } })), RunContextContentUnsupportedError);
    const abort = new AbortController();

    await assert.rejects(manager.prepare(['a'], settings, adapter({ countTokens: async () => {
      abort.abort();
      throw new RunContextContentUnsupportedError();
    } }), abort.signal), { name: 'AbortError' });
  });

  function adapter(overrides: Partial<RunContextAdapter<string>> = {}): RunContextAdapter<string> {
    return {
      contextWindowTokens: 1000,
      reservedOutputTokens: 200,
      countTokens: async input => input.join('').length,
      compact: async () => ['summary'],
      ...overrides,
    };
  }

  it('leaves disabled contexts unchanged without a provider capability', async () => {
    const input = ['a'];
    const result = await manager.prepare(input, { mode: 'disabled' });

    assert.deepEqual(result.items, input);
    assert.notEqual(result.items, input);
    assert.equal(result.compacted, false);
  });

  it('reserves output and compacts at 75 percent of the remaining input window', async () => {
    let target: number | undefined;
    const input = ['a'.repeat(600)];
    const result = await manager.prepare(input, { mode: 'auto' }, adapter({
      compact: async (_items, targetTokens) => {
        target = targetTokens;

        return ['summary'];
      },
    }));

    assert.equal(target, 400);
    assert.equal(result.compacted, true);
    assert.equal(input[0].length, 600);
  });

  it('does not compact below the threshold', async () => {
    const result = await manager.prepare(['a'.repeat(599)], { mode: 'auto' }, adapter({
      compact: async () => { throw new Error('Unexpected compaction'); },
    }));

    assert.equal(result.compacted, false);
  });

  it('rejects an unknown context window and missing provider capability', async () => {
    await assert.rejects(manager.prepare(['a'], { mode: 'auto' }), RunContextManagementError);
    await assert.rejects(manager.prepare(['a'], { mode: 'auto' }, adapter({ contextWindowTokens: undefined })), RunContextManagementError);
  });

  it('accepts an operator-supplied context window', async () => {
    const result = await manager.prepare(['a'], { mode: 'auto', contextWindowTokens: 2000 }, adapter({ contextWindowTokens: undefined }));

    assert.equal(result.compacted, false);
  });

  for (const catalogWindow of [undefined, 1000, 2000]) {
    it(`passes the effective operator/model window to compaction (catalog ${catalogWindow})`, async () => {
      let effectiveWindow: number | undefined;
      const controller = new AbortController();
      const result = await manager.prepare(['a'.repeat(700)], { mode: 'auto', contextWindowTokens: 1000 }, adapter({
        contextWindowTokens: catalogWindow,
        compact: async (_input, _target, signal, window) => {
          assert.equal(signal, controller.signal);
          effectiveWindow = window;

          return ['summary'];
        },
      }), controller.signal);

      assert.equal(effectiveWindow, 1000);
      assert.equal(result.compacted, true);
    });
  }

  it('cannot expand a known model window through an override', async () => {
    await assert.rejects(manager.prepare(['a'.repeat(801)], { mode: 'auto', contextWindowTokens: 2000 }, adapter()),
      (error: unknown) => error instanceof RunContextManagementError && error.reason === 'input_too_large');
  });

  it('does not send an already overflowing input to compaction', async () => {
    await assert.rejects(manager.prepare(['a'.repeat(801)], { mode: 'auto' }, adapter({
      compact: async () => { throw new Error('Must not send overflowing input'); },
    })), (error: unknown) => error instanceof RunContextManagementError && error.reason === 'input_too_large');
  });

  it('rejects ineffective compaction without changing the original input', async () => {
    const input = ['a'.repeat(700)];

    await assert.rejects(manager.prepare(input, { mode: 'auto' }, adapter({
      compact: async () => ['a'.repeat(650)],
    })), RunContextManagementError);
    assert.equal(input[0].length, 700);
  });

  it('rejects invalid ratios and token counts', async () => {
    await assert.rejects(manager.prepare(['a'], { mode: 'auto', targetRatio: 0.8 }, adapter()), RunContextManagementError);
    await assert.rejects(manager.prepare(['a'], { mode: 'auto' }, adapter({ countTokens: async () => Number.NaN })), RunContextManagementError);
  });

  it('honors cancellation after an outstanding compaction finishes', async () => {
    const abort = new AbortController();

    await assert.rejects(manager.prepare(['a'.repeat(700)], { mode: 'auto' }, adapter({
      compact: async () => {
        abort.abort();

        return ['summary'];
      },
    }), abort.signal), { name: 'AbortError' });
  });

  it('reports exhausted provider failures as recoverable context failures', async () => {
    await assert.rejects(manager.prepare(['a'], { mode: 'auto' }, adapter({
      countTokens: async () => { throw new Error('private provider error'); },
    })), (error: unknown) => error instanceof RunContextManagementError && error.reason === 'compaction_failed'
      && !error.message.includes('private'));
  });

  for (const error of [new SubagentStateError('budget_exhausted'), new OperationCancelledError('Parent closed')]) {
    it(`preserves ${error.name} when independent compaction admission is denied`, async () => {
      let dispatched = false;
      const compact = async () => {
        await Promise.reject(error);
        dispatched = true;
        return ['summary'];
      };
      await assert.rejects(manager.prepare(['a'.repeat(700)], { mode: 'auto' }, adapter({ compact })), caught => caught === error);
      assert.equal(dispatched, false);
    });
  }
});
