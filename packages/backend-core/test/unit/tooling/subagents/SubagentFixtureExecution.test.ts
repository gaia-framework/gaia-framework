import assert from 'node:assert/strict';
import type { LLMResponseOptions } from '../../../../src/core/domain/ports/ai/llm/LLMProvider.js';
import type { RunExecutionSession, RunExecutionBinding } from '../../../../src/core/domain/services/runs/RunExecutionSession.js';
import { ToolRoundBudget } from '../../../../src/core/domain/services/runs/ToolRoundBudget.js';
import { subagentFixtureProvider } from '../../../integration/subagents/support/providers/SubagentFixtureProvider.ts';
import { prepareSubagentFixtureRequest, consumeSubagentFixtureRound } from '../../../integration/subagents/support/providers/SubagentFixtureExecution.ts';

describe('Checkpointed deterministic subagent provider', () => {
  const done = { stage: 4, workerIds: ['retained-child'], observations: ['retained result'] };

  it('uses restored provider state without replaying the initial spawn decision', async () => {
    const fixture = options(done);
    const provider = await subagentFixtureProvider.create({
      toolCalls: {
        async *execute() {
          yield assert.fail('A restored final stage must not spawn again');
        },
        async *resume() {
          yield assert.fail('There is no pending tool checkpoint');
        },
      }
    });
    const events = [];

    for await (const event of provider.getResponseEvents!(fixture.value))
      events.push(event);

    assert(events.some(event => event.event === 'message.completed' && JSON.stringify(event).includes('retained result')));
    assert.deepEqual(fixture.bindings, [{ provider: 'external:subagent-fixture', model: 'subagent-fixture/parent', codecVersion: 1 }]);
    assert.equal(fixture.budget.consumed, 0);
  });

  it('rejects malformed restored context before any scripted tool decision', async () => {
    for (const invalid of [null, { ...done, stage: -1 }, { ...done, stage: Number.NaN }, { ...done, workerIds: [7] }, { ...done, observations: [false] }]) {
      const fixture = options(invalid);

      await assert.rejects(prepareSubagentFixtureRequest(fixture.value, done));
    }
  });

  it('consumes the persisted round budget and refuses a new batch at its limit', () => {
    const fixture = options(done, new ToolRoundBudget(2, 1));

    consumeSubagentFixtureRound(fixture.value);
    assert.equal(fixture.budget.consumed, 2);
    assert.throws(() => consumeSubagentFixtureRound(fixture.value));
    assert.equal(fixture.budget.consumed, 2);
  });

  it('resumes a checkpoint at its existing limit without consuming the same tool round twice', async () => {
    const fixture = options(undefined, new ToolRoundBudget(3, 3));
    let resumed = 0;
    const provider = await subagentFixtureProvider.create({
      toolCalls: {
        async *execute() {
          yield assert.fail('Resuming a complete batch must not submit a new batch');
        },
        async *resume() {
          resumed++;
          yield { kind: 'completed' as const, continuation: done, outcomes: [] };
        },
      }
    });

    fixture.value.approvalResumeCheckpoint = {
      id: 'checkpoint',
      runId: 'run',
      provider: 'external:subagent-fixture',
      kind: 'execution',
      durableExecution: true,
      consumedRounds: 3,
      approvalRequestId: null,
      status: 'executing',
      baseSnapshotRunId: 'run',
      baseMessageCount: 0,
      continuationDelta: [],
      toolCalls: [],
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const events = [];

    for await (const event of provider.getResponseEvents!(fixture.value))
      events.push(event);

    assert.equal(resumed, 1);
    assert.equal(fixture.budget.consumed, 3);
    assert(events.some(event => event.event === 'message.completed'));
  });

  it('requires a native execution session instead of silently executing as legacy', async () => {
    const value: LLMResponseOptions = { messages: [], model: 'subagent-fixture/parent', userId: 'user' };

    await assert.rejects(prepareSubagentFixtureRequest(value, done));
  });
});

function options(restored?: unknown, budget = new ToolRoundBudget(null)) {
  const bindings: RunExecutionBinding[] = [];
  const session: RunExecutionSession = {
    authority: { runId: 'run', ownerId: 'worker' },
    toolRoundBudget: budget,
    prepareExternalTurn: async <T>(_binding: unknown, messages: T[]) => messages,
    getPreparedInput: () => [],
    prepareRequest: async <T>(binding: RunExecutionBinding, input: readonly T[]): Promise<T[]> => {
      bindings.push(binding);

      return restored === undefined ? [...input] : [restored] as T[];
    },
  };
  const value: LLMResponseOptions = {
    messages: [],
    model: 'subagent-fixture/parent',
    userId: 'user',
    runId: 'run',
    tools: [],
    toolExecutionContext: { userId: 'user', runId: 'run', subagentCoordination: true, executionSession: session },
  };

  return { value, bindings, budget };
}
