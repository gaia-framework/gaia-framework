import assert from 'node:assert/strict';
import { appendFile, access } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { LLMProviderFactoryRegistration } from '../../../src/core/domain/ports/ai/llm/LLMProviderFactory.js';
import type { LLMResponseOptions } from '../../../src/core/domain/ports/ai/llm/LLMProvider.js';
import type { LLMExecutionEvent } from '../../../src/core/domain/models/messages/MessageEvent.js';
import type { RunApprovalJsonValue } from '../../../src/core/domain/models/runs/RunApproval.js';
import type { ApprovalAwareToolCallCoordinator, ApprovalToolCallEvent, ProviderToolCall } from '../../../src/core/domain/services/runs/ApprovalAwareToolCallCoordinator.js';
import { resolveRunQualificationHoldMs } from './RunEndurancePolicy.ts';

export const RUN_QUALIFICATION_MODEL = 'unified-qualification/controlled';
export interface RunQualificationState {
  scenario: string; round: number; total: number; workerId: string; phase: 'work' | 'wait' | 'done';
  joinedObservation?: string;
}

export function readRunQualificationState(value: unknown): RunQualificationState {
  assert(value && typeof value === 'object');
  const state = value as RunQualificationState;

  assert(['short', 'rounds', 'assignments', 'restart', 'endurance', 'approval', 'cancel', 'child', 'child-hold', 'child-approval'].includes(state.scenario));
  assert(Number.isSafeInteger(state.round) && state.round >= 0 && Number.isSafeInteger(state.total) && state.total >= 0 && state.total <= 120);
  assert(typeof state.workerId === 'string' && ['work', 'wait', 'done'].includes(state.phase));
  assert(state.joinedObservation === undefined || typeof state.joinedObservation === 'string' && state.joinedObservation.length <= 8192);

  return { ...state };
}

export const runQualificationProvider: LLMProviderFactoryRegistration<RunQualificationState> = {
  id: 'unified-qualification',
  toolApprovals: {
    continuationCodec: {
      version: 1,
      encode: state => [readRunQualificationState(state) as unknown as RunApprovalJsonValue],
      decode: values => readRunQualificationState(values[0]),
    }
  },
  create: ({ toolCalls }) => ({
    id: 'unified-qualification',
    supportsSubagentCoordination: () => true,
    supportsBoundedSubagentExecution: () => true,
    getModels: async () => [{
      id: RUN_QUALIFICATION_MODEL,
      provider: 'unified-qualification',
      providerModel: 'controlled',
      displayName: 'Isolated unified Run qualification',
      type: 'llm',
      supportsTools: true,
      maxContextLength: 131072
    }],
    isValidModel: async model => model === RUN_QUALIFICATION_MODEL,
    getResponse: async () => {
      throw new Error('Qualification uses the lifecycle event adapter');
    },
    getResponseEvents: options => stream(toolCalls, options),
  }),
};

async function* stream(coordinator: ApprovalAwareToolCallCoordinator<RunQualificationState>, options: LLMResponseOptions): AsyncGenerator<LLMExecutionEvent> {
  const context = options.toolExecutionContext;
  const session = context?.executionSession;
  const directory = process.env.GAIA_UNIFIED_QUALIFICATION_DIRECTORY;

  assert(context && session && options.runId && directory && process.env.GAIA_SUBAGENT_FIXTURE_PROCESS === 'true');
  let initialState: RunQualificationState | undefined;

  for (const message of [...options.messages].reverse()) {
    if (message.role !== 'user') continue;

    try {
      initialState = readRunQualificationState(JSON.parse(message.content.flatMap(item => item.type === 'text' ? [item.text] : []).join('')));
      break;
    }
    catch { /* Canonical join observations are not new scripted instructions. */ }
  }

  assert(initialState, 'A canonical qualification request is required');
  let state: RunQualificationState = initialState;

  if (options.approvalResumeCheckpoint) {
    const resumed = yield* relay(coordinator.resume({
      checkpoint: options.approvalResumeCheckpoint,
      model: options.model,
      selectedTools: options.tools ?? [],
      context,
      abortSignal: options.abortSignal
    }));

    if (!resumed) return;

    state = resumed;
  }

  while (true) {
    options.abortSignal?.throwIfAborted();
    const [prepared] = await session.prepareRequest({ provider: 'external:unified-qualification', model: options.model, codecVersion: 1 }, [state], {
      contextWindowTokens: 131072,
      reservedOutputTokens: 256,
      countTokens: async values => Math.ceil(JSON.stringify(values).length / 4) + 256,
      compact: async () => {
        throw new Error('This bounded scripted qualification does not qualify compaction');
      },
    });

    state = readRunQualificationState(prepared);
    await appendFile(join(directory, 'unified-provider-boundaries.jsonl'), JSON.stringify({
      runId: options.runId,
      scenario: state.scenario,
      round: state.round,
      pid: process.pid,
      at: new Date().toISOString()
    }) + '\n');

    if (state.scenario === 'child-hold') await hold(directory, options.runId, options.abortSignal ?? undefined);
    // Scripted usage is controlled accounting evidence, not vendor billing evidence.
    await context.onModelUsage?.({ inputTokens: 20, outputTokens: 5, cachedInputTokens: 4, reasoningOutputTokens: 2 });

    if (state.phase === 'done' || state.scenario === 'short' || state.scenario === 'child' || state.scenario === 'child-hold'
      || state.scenario === 'rounds' && state.round >= state.total
      || state.scenario === 'child-approval' && state.round >= 1) break;

    session.toolRoundBudget.consume();
    const call = runQualificationCall(state, options.runId);
    const next = { ...state, round: state.round + 1 };
    const advanced = yield* relay(coordinator.execute({
      runId: options.runId,
      userId: options.userId,
      model: options.model,
      baseMessageCount: options.messages.length,
      selectedTools: options.tools ?? [],
      calls: [call],
      continuation: next,
      context,
      abortSignal: options.abortSignal
    }));

    if (!advanced) return;

    state = advanced;
    await context.beforeModelContinuation?.();
  }

  yield {
    event: 'message.completed',
    type: 'message.completed',
    message: {
      role: 'assistant',
      content: [{
        type: 'text',
        text: state.scenario === 'endurance'
          ? `Unified endurance aggregate\n${state.joinedObservation ?? ''}` : `Unified qualification completed ${state.scenario} ${state.round}`
      }]
    }
  };
}

export function runQualificationCall(state: RunQualificationState, runId: string): ProviderToolCall {
  const providerCallId = `${runId}:unified:${state.round}`;

  if (state.scenario === 'rounds') return { providerCallId, toolName: 'subagent_list', arguments: {} };

  if (state.scenario === 'child-approval') return {
    providerCallId,
    toolName: 'approval_required_calculator',
    arguments: { left: 77, right: 3, operation: 'add' }
  };

  if (!state.workerId) {
    const scenario = ['restart', 'cancel', 'endurance'].includes(state.scenario) ? 'child-hold' : state.scenario === 'approval' ? 'child-approval' : 'child';

    return {
      providerCallId,
      toolName: 'subagent_spawn',
      arguments: {
        name: 'Unified qualification worker',
        task: JSON.stringify({ scenario, round: 0, total: 0, workerId: '', phase: 'work' })
      }
    };
  }

  if (state.scenario === 'assignments' && state.round < state.total)
    return {
      providerCallId,
      toolName: 'subagent_message',
      arguments: {
        subagentId: state.workerId,
        task: JSON.stringify({ scenario: 'child', round: 0, total: 0, workerId: '', phase: 'work' })
      }
    };

  return { providerCallId, toolName: 'subagent_wait', arguments: { subagentIds: [state.workerId] } };
}

async function* relay(events: AsyncIterable<ApprovalToolCallEvent<RunQualificationState>>): AsyncGenerator<LLMExecutionEvent, RunQualificationState | undefined> {
  let state: RunQualificationState | undefined;

  for await (const event of events) {
    if (event.kind === 'tool_invocation') yield {
      event: 'message.tool_invocation.updated',
      type: 'message.tool_invocation.updated',
      toolInvocation: event.toolInvocation
    };
    else if (event.kind === 'approval_required') {
      yield event.event;

      return;
    }
    else {
      state = readRunQualificationState(event.continuation);

      for (const outcome of event.outcomes) {
        assert.equal(outcome.status, 'completed', JSON.stringify(outcome));
        const output = outcome.output;

        if (!output || typeof output !== 'object' || Array.isArray(output)) continue;

        if (typeof output.id === 'string' && !state.workerId) state.workerId = output.id;

        if (output.kind === 'completed') {
          state.phase = 'done';

          if (state.scenario === 'endurance') {
            assert(typeof output.observation === 'string' && output.observation.length <= 8192);
            state.joinedObservation = output.observation;
          }
        }
      }
    }
  }

  return state;
}

async function hold(directory: string, runId: string, signal?: AbortSignal): Promise<void> {
  const deadline = Date.now() + resolveRunQualificationHoldMs(Number(process.env.GAIA_UNIFIED_QUALIFICATION_HOLD_MS ?? 180000));

  while (Date.now() < deadline) {
    signal?.throwIfAborted();

    try {
      await access(join(directory, `unified-release-${runId}`));

      return;
    }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }

    await delay(50, undefined, { signal });
  }

  throw new Error('Owned qualification hold expired without release');
}
