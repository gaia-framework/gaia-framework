import assert from 'node:assert/strict';
import type { LLMResponseOptions } from '../../../../../src/core/domain/ports/ai/llm/LLMProvider.js';

export interface SubagentFixtureState { stage: number; workerIds: string[]; observations: string[] }

export const FIXTURE_OUTPUT_TOKENS = 256;

/** Scripted model requests use the same protected working context as vendor adapters. */
export async function prepareSubagentFixtureRequest(options: LLMResponseOptions, state: SubagentFixtureState): Promise<SubagentFixtureState> {
  const context = options.toolExecutionContext;
  const session = context?.executionSession;

  assert(session, 'The deterministic provider requires mandatory checkpointed execution');
  const [prepared] = await session.prepareRequest({ provider: 'external:subagent-fixture', model: options.model, codecVersion: 1 }, [state], {
    contextWindowTokens: 8192,
    reservedOutputTokens: FIXTURE_OUTPUT_TOKENS,
    countTokens: async values => Math.ceil(JSON.stringify(values).length / 4) + 256,
    compact: async () => {
      throw new Error('This deterministic provider does not qualify context compaction');
    },
  });

  assert(prepared && Number.isSafeInteger(prepared.stage) && prepared.stage >= 0
    && Array.isArray(prepared.workerIds) && prepared.workerIds.every(value => typeof value === 'string')
    && Array.isArray(prepared.observations) && prepared.observations.every(value => typeof value === 'string'));
  // Controlled accounting only; no vendor inference or billing is represented.
  await context.onModelUsage?.({ inputTokens: 20, outputTokens: 5 });

  return prepared;
}

export function consumeSubagentFixtureRound(options: LLMResponseOptions): void {
  const session = options.toolExecutionContext?.executionSession;

  assert(session);
  session.toolRoundBudget.consume();
}
