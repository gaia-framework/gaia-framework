import assert from 'node:assert/strict';
import type { ProviderToolCall, ProviderToolCallOutcome } from '../../../../../src/core/domain/services/runs/ApprovalAwareToolCallCoordinator.js';
import type { SubagentFixtureState } from './SubagentFixtureExecution.ts';

/** Drive normal team tools from their actual receipts, including the protected wait continuation. */
export function teamCalls(runId: string, state: SubagentFixtureState): ProviderToolCall[] {
  const callId = runId + ':team:' + state.stage;
  const keys = ['alpha', 'beta'];

  switch (state.stage) {
    case 0:
      return [{
        providerCallId: callId,
        toolName: 'team_plan',
        arguments: {
          objective: 'Verify two separate calculations',
          roles: keys.map(key => ({ key, name: 'Fixture approval ' + key })),
          tasks: keys.map(key => ({
            key, role: key, dependsOn: [],
            instructions: 'Fixture approval ' + key + ' initial task',
            acceptance: 'Provide the approved calculator result',
          })),
        },
      }];
    case 1: {
      const plan = JSON.parse(state.observations[0]);

      return keys.map((key, index) => ({
        providerCallId: callId + ':' + key, toolName: 'team_assign',
        arguments: { ...plan.tasks[index].assignWith, inputs: [] },
      }));
    }
    case 2:
      return [{ providerCallId: callId, toolName: 'subagent_wait', arguments: { subagentIds: state.workerIds } }];
    case 3:
      return keys.map(key => ({ providerCallId: callId + ':' + key, toolName: 'team_read', arguments: { key } }));
    case 4:
      return state.observations.map(item => {
        const { task, decideWith } = JSON.parse(item);
        assert.equal(task.state, 'review');
        const result = task.attempts[0].result;
        const rejected = result.includes('tool_approval_rejected');
        assert(rejected || result.includes('"result":80'), 'An accepted calculation must have a result');

        return {
          providerCallId: callId + ':' + task.key,
          toolName: 'team_decide',
          arguments: {
            ...decideWith,
            decision: rejected ? 'abandon' : 'accept',
            reason: rejected ? 'Calculator permission denied' : 'Calculator returned 80',
          },
        };
      });
    default:
      throw new Error('Unexpected team stage ' + state.stage);
  }
}

export function advanceTeam(state: SubagentFixtureState, outcomes: readonly ProviderToolCallOutcome[]): SubagentFixtureState {
  const observations = outcomes.map(outcome => {
    assert.equal(outcome.status, 'completed', JSON.stringify(outcome));
    const output = outcome.output;
    assert(output && typeof output === 'object' && !Array.isArray(output) && !('error' in output), JSON.stringify(outcome));

    return JSON.stringify(output);
  });

  if (state.stage === 2) {
    const workerIds = observations.map(item => JSON.parse(item).subagentId);
    assert.equal(new Set(workerIds).size, 2);
    return { ...state, workerIds, observations: [] };
  }

  return { ...state, observations };
}
