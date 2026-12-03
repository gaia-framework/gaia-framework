import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { createRetentionDriver } from './ContextRetentionProviders.ts';
import { assertRetentionArguments, RETENTION_PROBES, RETENTION_TOOL, retentionHistory } from './ContextRetentionScenario.ts';
import type { LLMProviderFactoryRegistration } from '../../../src/core/domain/ports/ai/llm/LLMProviderFactory.js';
import type { LLMResponseOptions } from '../../../src/core/domain/ports/ai/llm/LLMProvider.js';
import type { ApprovalAwareToolCallCoordinator, ApprovalToolCallEvent } from '../../../src/core/domain/services/runs/ApprovalAwareToolCallCoordinator.js';
import type { LLMExecutionEvent } from '../../../src/core/domain/models/messages/MessageEvent.js';
import type { RunApprovalJsonValue } from '../../../src/core/domain/models/runs/RunApproval.js';
import type { ToolSpec } from '../../../src/core/infrastructure/ai/tools/base/ToolSpec.js';
import type { RunApprovalService } from '../../../src/core/domain/services/runs/RunApprovalService.js';
import type { RunExecutionSession } from '../../../src/core/domain/services/runs/RunExecutionSession.js';

interface RetentionState {
  phase: number;
  items: unknown[];
  pendingKind: 'archive' | 'probe' | 'gate';
  pendingCallId: string;
}

type Driver = Awaited<ReturnType<typeof createRetentionDriver>>;

export function retentionProviderName(): 'openai' | 'google' | 'anthropic' {
  const provider = process.env.GAIA_RUN_DURABLE_API_REAL_PROVIDER;
  assert(provider === 'openai' || provider === 'google' || provider === 'anthropic', 'Select an explicit real retention provider');
  return provider;
}

export const retentionArchive = () => ({ history: retentionHistory(), retainedBytes: 'original-retention-record\n'.repeat(2000) });

async function activeCheckpointId(runId: string): Promise<string> {
  const { getActiveContainer } = await import(new URL('../../../build/src/infrastructure/runtime/runtimeContext.js', import.meta.url).href);
  const { default: CoreTypes } = await import(new URL('../../../build/src/core/infrastructure/di/types.js', import.meta.url).href);
  const approvals: RunApprovalService = getActiveContainer().get(CoreTypes.RunApprovalService);
  const checkpoint = await approvals.getActiveCheckpointForRun(runId);
  assert(checkpoint?.durableExecution);
  return checkpoint.id;
}

async function applyOutcome(state: RetentionState, output: RunApprovalJsonValue, driver: Driver, runId: string): Promise<RetentionState> {
  if (state.pendingKind === 'archive') {
    const bounded = output as { truncated: boolean; reference: { checkpointId: string; providerCallId: string } };
    assert.equal(bounded.truncated, true);
    process.send?.({ kind: 'result-reference', runId, ...bounded.reference });
  }
  if (state.pendingKind === 'probe') {
    const probe = RETENTION_PROBES[(state.phase === 4 ? 3 : state.phase) - 1];
    assert(output && typeof output === 'object' && !Array.isArray(output));
    const answered = await driver.answer(driver.appendResult(state.items, state.pendingCallId, output));
    assert.equal(answered.text.trim(), probe.expectedAnswer, 'The actual model must use the tool receipt');
    state.items = answered.items;
  }
  return { ...state, phase: state.phase + 1 };
}

async function* relay(
  events: AsyncIterable<ApprovalToolCallEvent<RetentionState>>,
  driver: Driver,
  runId: string,
): AsyncGenerator<LLMExecutionEvent, RetentionState | undefined> {
  for await (const event of events) {
    if (event.kind === 'tool_invocation') {
      yield { type: 'message.tool_invocation.updated', event: 'message.tool_invocation.updated', toolInvocation: event.toolInvocation };
    }
    if (event.kind === 'approval_required') {
      yield event.event;
      return;
    }
    if (event.kind === 'completed') {
      assert.equal(event.outcomes.length, 1);
      assert.equal(event.outcomes[0].status, 'completed');
      return applyOutcome(event.continuation, event.outcomes[0].output, driver, runId);
    }
  }
}

async function prepareWorkingContext(
  state: RetentionState,
  driver: Driver,
  session: RunExecutionSession,
  signal?: AbortSignal,
): Promise<RetentionState> {
  const forceCompaction = state.phase >= 1 && state.phase <= 3;
  const items = state.phase === 2 || state.phase === 3
    ? [...state.items, ...driver.padding(state.phase)] : state.items;
  const inputTokens = await driver.adapter.countTokens(items, signal);
  const testWindow = Math.ceil(inputTokens / 0.8) + driver.adapter.reservedOutputTokens;

  // Lower the test budget using measured provider tokens, never raise the model limit.
  const adapter = {
    contextWindowTokens: forceCompaction
      ? Math.min(testWindow, driver.adapter.contextWindowTokens ?? testWindow)
      : driver.adapter.contextWindowTokens,
    reservedOutputTokens: driver.adapter.reservedOutputTokens,
    countTokens: driver.adapter.countTokens.bind(driver.adapter),
    compact: driver.adapter.compact.bind(driver.adapter),
  };
  const prepared = await session.prepareRequest({
    provider: `external:durable-retention:${driver.provider}`,
    model: driver.model,
    codecVersion: 1,
  }, items, adapter);

  if (forceCompaction) driver.assertCompaction(prepared);
  return { ...state, items: prepared };
}

async function* stream(coordinator: ApprovalAwareToolCallCoordinator<RetentionState>, options: LLMResponseOptions): AsyncGenerator<LLMExecutionEvent> {
  const context = options.toolExecutionContext;
  const session = context?.executionSession;
  assert(options.runId && context && session);
  const driver = createRetentionDriver(retentionProviderName());
  let state: RetentionState = {
    phase: 0,
    items: driver.initialItems,
    pendingKind: 'archive',
    pendingCallId: `${options.runId}:archive`,
  };

  if (options.approvalResumeCheckpoint) {
    const resumed = yield* relay(coordinator.resume({
      checkpoint: options.approvalResumeCheckpoint,
      model: `${driver.provider}/${driver.model}`,
      selectedTools: options.tools ?? [],
      context,
      abortSignal: options.abortSignal,
    }), driver, options.runId);
    if (!resumed) return;
    state = resumed;
  }

  while (state.phase <= 4) {
    state = await prepareWorkingContext(state, driver, session, options.abortSignal ?? undefined);

    if (state.phase === 4 && process.env.GAIA_FIXTURE_RETENTION_CONTINUE !== 'true') {
      process.send?.({ kind: 'retention-boundary', runId: options.runId });
      await delay(120_000, undefined, { signal: options.abortSignal ?? undefined });
      throw new Error('Parent must restart the backend at the persisted retention boundary');
    }

    const call = await nextRetentionCall(state, driver, options.runId);
    state = call.state;
    session.toolRoundBudget.consume();
    const next = yield* relay(coordinator.execute({
      runId: options.runId,
      userId: options.userId,
      model: `${driver.provider}/${driver.model}`,
      baseMessageCount: 0,
      selectedTools: options.tools ?? [],
      calls: [{
        providerCallId: state.pendingCallId,
        toolName: call.name,
        arguments: call.arguments,
      }],
      continuation: state,
      context,
      abortSignal: options.abortSignal,
    }), driver, options.runId);
    if (!next) return;
    state = next;
  }
  yield { type: 'message.completed', event: 'message.completed', message: {
    role: 'assistant', content: [{ type: 'text', text: 'All three retained workspace checkpoints verified after backend recovery.' }],
  } };
}

async function nextRetentionCall(state: RetentionState, driver: Driver, runId: string) {
  if (state.phase === 0) return { state, name: 'archive_retention_history', arguments: {} };

  if (state.phase === 3) {
    return {
      state: { ...state, pendingKind: 'gate' as const, pendingCallId: `${runId}:gate` },
      name: 'release_retention_gate', arguments: {},
    };
  }

  const checkpoint = state.phase === 4 ? 3 : state.phase;
  const response = await driver.requestTool(state.items, RETENTION_PROBES[checkpoint - 1].prompt);
  assertRetentionArguments(response.arguments, checkpoint);

  return {
    state: { ...state, items: response.items, pendingKind: 'probe' as const, pendingCallId: response.callId },
    name: RETENTION_TOOL.name,
    arguments: response.arguments as RunApprovalJsonValue,
  };
}

export const retentionProvider: LLMProviderFactoryRegistration<RetentionState> = {
  id: 'durable-retention',
  toolApprovals: { continuationCodec: {
    version: 1,
    encode: state => [state as unknown as RunApprovalJsonValue],
    decode: values => values[0] as unknown as RetentionState,
  } },
  create: ({ toolCalls }) => ({
    id: 'durable-retention',
    getModels: () => Promise.resolve([{
      id: 'durable-retention/actions', providerModel: 'durable-retention/actions', displayName: 'Real retention fixture',
      provider: 'Retention acceptance', type: 'llm', maxContextLength: 32768,
    }]),
    isValidModel: model => Promise.resolve(model === 'durable-retention/actions'),
    getResponse: () => Promise.reject(new Error('Use streaming retention fixture')),
    async *getResponseStream(options) {
      try {
        yield* stream(toolCalls, options);
      } catch (error) {
        // Assertion details contain only the synthetic task. Do not print SDK
        // request objects, headers or arbitrary provider error payloads.
        console.error(JSON.stringify({ kind: 'retention-check-failed',
          detail: error instanceof assert.AssertionError ? error.message.slice(0, 4000) : 'provider-operation-failed' }));
        throw error;
      }
    },
  }),
};

export const retentionTool: ToolSpec = {
  id: 'durable-retention-tool', isEnabled: true,
  description: 'Harmless isolated retention and approval acceptance operations',
  functions: [RETENTION_TOOL, { name: 'archive_retention_history', description: 'Retain original acceptance evidence', parameters: { type: 'object' as const, properties: {} } },
    { name: 'release_retention_gate', description: 'Harmless approval gate; publication is never executed', parameters: { type: 'object' as const, properties: {} } }].map(schema => ({
    schema,
    approval: { mode: schema.name === 'release_retention_gate' ? 'always' : 'allow' },
    async handler(args: unknown, _userId, _conversationId, context) {
      assert(context?.runId && context.invocation);
      const checkpointId = context.checkpointClaimId ?? await activeCheckpointId(context.runId);
      process.send?.({ kind: 'retention-tool', runId: context.runId, toolName: schema.name,
        providerCallId: context.invocation.providerToolCallId, checkpointId, arguments: args });
      if (schema.name === 'archive_retention_history') return retentionArchive();
      if (schema.name === 'release_retention_gate') return { status: 'completed', releasedByAuthoritativeApproval: true };
      const checkpoint = (args as { checkpoint: number }).checkpoint;
      assertRetentionArguments(args, checkpoint);
      return RETENTION_PROBES[checkpoint - 1].toolResult;
    },
  })),
};
