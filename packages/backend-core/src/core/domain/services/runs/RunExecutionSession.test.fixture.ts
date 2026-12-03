import type { RunExecutionSession } from './RunExecutionSession.js';
import { ToolRoundBudget } from './ToolRoundBudget.js';

export function createRunExecutionSession(runId: string): RunExecutionSession {
  return {
    authority: { runId, ownerId: 'test-worker' },
    toolRoundBudget: new ToolRoundBudget(null),
    prepareExternalTurn: async (_binding, messages) => messages,
    prepareRequest: async (_binding, items) => [...items],
    getPreparedInput: () => [],
  };
}
