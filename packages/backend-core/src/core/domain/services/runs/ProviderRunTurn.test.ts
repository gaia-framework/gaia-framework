import assert from 'node:assert/strict';
import type { LLMProvider, LLMResponseOptions } from '../../ports/ai/llm/LLMProvider.js';
import { RunRecoveryRequiredError } from '../../errors/RunRecoveryRequiredError.js';
import { ToolRoundBudget } from './ToolRoundBudget.js';
import {
  assertExternalResume, assertExternalTurnResumed, beginExternalToolBatch, completeExternalResume,
  getRoutableProviderModels, prepareProviderRunTurn, registerExternalRunProvider,
} from './ProviderRunTurn.js';

describe('External provider Run contract', () => {
  const provider = registerExternalRunProvider({
    id: 'demo',
    getModels: async () => ['demo/one', 'other/two', 'demo/missing', 'demo/broken'].map(id => ({
      id, supportedHostedTools: ['demo_search'],
    })),
    isValidModel: async (id: string) => {
      if (id === 'demo/broken') throw new Error('invalid configuration');
      return id === 'demo/one';
    },
  } as unknown as LLMProvider);

  it('offers only models that belong to and can be served by this adapter', async () => {
    assert.deepEqual(await getRoutableProviderModels(provider), [
      { id: 'demo/one', supportsTools: false, supportedHostedTools: [] },
    ]);
  });

  it('rejects a durable built-in dispatch without its owning session', async () => {
    const options = { runId: 'run-1', toolExecutionContext: { execution: { durable: true } } } as LLMResponseOptions;
    await assert.rejects(prepareProviderRunTurn({ id: 'openai' } as LLMProvider, options), RunRecoveryRequiredError);
  });

  it('requires the same checkpoint on replacement and charges only fresh tool rounds', async () => {
    const budget = new ToolRoundBudget(2, 0);
    const session = {
      authority: { runId: 'run-1' }, toolRoundBudget: budget,
      prepareExternalTurn: async () => [],
    };
    const options = {
      model: 'demo/one', runId: 'run-1', messages: [],
      toolExecutionContext: { execution: { durable: true }, executionSession: session },
      approvalResumeCheckpoint: { id: 'approved', provider: 'external:demo', runId: 'run-1' },
    } as unknown as LLMResponseOptions;
    const context = { ...options.toolExecutionContext! };
    await prepareProviderRunTurn(provider, options);
    assert.throws(() => assertExternalTurnResumed(context), RunRecoveryRequiredError);
    assert.throws(() => beginExternalToolBatch(context), RunRecoveryRequiredError);
    assert.throws(() => assertExternalResume(context, 'other'), RunRecoveryRequiredError);
    assertExternalResume(context, 'approved');
    completeExternalResume(context);
    assertExternalTurnResumed(context);
    assert.equal(budget.consumed, 0);
    beginExternalToolBatch(context);
    assert.equal(budget.consumed, 1);
    budget.consume();
    beginExternalToolBatch(context);
    assert.equal(budget.consumed, 2);
    await assert.rejects(prepareProviderRunTurn(provider, { ...options, runId: 'other' }), RunRecoveryRequiredError);
  });
});
