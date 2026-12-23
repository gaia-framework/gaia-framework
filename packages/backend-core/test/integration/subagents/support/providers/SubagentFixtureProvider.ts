import type { LLMProviderFactoryRegistration } from '../../../../../src/core/domain/ports/ai/llm/LLMProviderFactory.js';
import type { LLMResponseOptions } from '../../../../../src/core/domain/ports/ai/llm/LLMProvider.js';
import type { LLMExecutionEvent } from '../../../../../src/core/domain/models/messages/MessageEvent.js';
import type { ToolInvocationContentItem } from '../../../../../src/core/domain/models/messages/Message.js';
import type { RunApprovalJsonValue } from '../../../../../src/core/domain/models/runs/RunApproval.js';
import type { ApprovalAwareToolCallCoordinator, ApprovalToolCallEvent, ProviderToolCall, ProviderToolCallOutcome } from '../../../../../src/core/domain/services/runs/ApprovalAwareToolCallCoordinator.js';
import { pauseSubagentForStartupRecovery } from '../barriers/SubagentStartupRecoveryBarrier.ts';
import { enterSubagentParallelBarrier } from '../barriers/SubagentParallelBarrier.ts';
import { teamCalls, advanceTeam } from './SubagentTeamFixture.ts';
import { streamProgressFixture } from './SubagentProgressFixture.ts';
import { streamConcurrentProgressFixture } from './SubagentConcurrentProgressFixture.ts';
import { FIXTURE_OUTPUT_TOKENS, prepareSubagentFixtureRequest, consumeSubagentFixtureRound } from './SubagentFixtureExecution.ts';

interface Continuation {
  stage: number;
  workerIds: string[];
  observations: string[];
}

const models = ['subagent-fixture/parent', 'subagent-fixture/child', 'subagent-fixture/join', 'subagent-fixture/approval', 'subagent-fixture/control', 'subagent-fixture/external-join', 'subagent-fixture/parallel', 'subagent-fixture/parallel-ten', 'subagent-fixture/multiuser', 'subagent-fixture/parallel-one'];

/** Every stage is encoded in the durable provider continuation; process memory carries no workflow state. */
models.push('subagent-fixture/progress', 'subagent-fixture/reuse', 'subagent-fixture/progress-concurrent');

export const subagentFixtureProvider: LLMProviderFactoryRegistration<Continuation> = {
  id: 'subagent-fixture',
  toolApprovals: {
    continuationCodec: {
      version: 1,
      encode: state => [{ stage: state.stage, workerIds: state.workerIds, observations: state.observations }],
      decode: values => {
        const value = values[0];

        if (!isObject(value) || !Number.isInteger(value.stage) || typeof value.stage !== 'number'
          || !isStringArray(value.workerIds) || !isStringArray(value.observations))
          throw new Error('Invalid deterministic subagent continuation');

        return { stage: value.stage, workerIds: value.workerIds, observations: value.observations };
      },
    },
  },
  create: ({ toolCalls }) => ({
    id: 'subagent-fixture',
    supportsSubagentCoordination: () => true,
    supportsBoundedSubagentExecution: () => true,
    getModels: async () => models.map(id => ({
      id,
      provider: 'subagent-fixture',
      providerModel: id.split('/')[1],
      displayName: id,
      type: 'llm',
      supportsTools: true,
      // Voice approval exercises the full team and continuity instructions. Advertise
      // its actual output reservation, leaving the budget-test models on policy defaults.
      ...(id === 'subagent-fixture/approval' && { defaultSettings: { maxTokens: FIXTURE_OUTPUT_TOKENS } }),
      maxContextLength: 8192
    })),
    isValidModel: async model => models.includes(model),
    getResponse: async options => {
      for await (const event of streamFixture(toolCalls, options)) {
        if (event.event === 'approval.required')
          throw new Error('The fixture should not request human approval');

        if (event.event === 'message.completed' && 'message' in event && event.message)
          return event.message;
      }

      throw new Error('Fixture did not produce a final response');
    },
    getResponseEvents: options => streamFixture(toolCalls, options),
  }),
};

async function* streamFixture(
  toolCalls: ApprovalAwareToolCallCoordinator<Continuation>,
  options: LLMResponseOptions,
): AsyncGenerator<LLMExecutionEvent> {
  if (options.model.endsWith('/progress-concurrent')) {
    yield* streamConcurrentProgressFixture(toolCalls, options);

    return;
  }

  if (options.model.endsWith('/progress') || options.model.endsWith('/reuse')) {
    yield* streamProgressFixture(toolCalls, options);

    return;
  }

  await pauseSubagentForStartupRecovery(options, latestUserText(options));

  if (!options.toolExecutionContext?.subagentCoordination) {
    yield* streamChildFixture(toolCalls, options);
  } else {
    yield* streamParentFixture(toolCalls, options);
  }
}

async function* streamChildFixture(
  toolCalls: ApprovalAwareToolCallCoordinator<Continuation>, options: LLMResponseOptions,
): AsyncGenerator<LLMExecutionEvent> {
  if (latestUserText(options).includes('Fixture control initial')) {
    await prepareSubagentFixtureRequest(options, { stage: 0, workerIds: [], observations: [] });
    await pauseUntilCancelled(options);
    yield completed(options, 'Fixture control initial result');

    return;
  }

  if (options.toolExecutionContext?.subagentBudget && latestUserText(options).includes('Fixture approval')) {
    yield* approvalChild(toolCalls, options);

    return;
  }

  await prepareSubagentFixtureRequest(options, { stage: 0, workerIds: [], observations: [] });

  if (parallelWorkerCount(options.model) && options.toolExecutionContext?.subagentBudget) {
    const directory = process.env.GAIA_SUBAGENT_PARALLEL_BARRIER;

    if (!directory || !options.runId) throw new Error('Parallel child provider requires its owned test barrier');

    await enterSubagentParallelBarrier(directory, options.runId, options.abortSignal ?? undefined,
      Number(process.env.GAIA_SUBAGENT_PARALLEL_TIMEOUT_MS ?? 30_000));
  }
  // Leave enough time for the parent to park and for restart tests to observe a real wait.
  await new Promise<void>(resolve => setTimeout(resolve, childFixtureDuration(options)));
  yield completed(options, `Fixture child result: ${latestUserText(options)}`);
}

async function* streamParentFixture(
  toolCalls: ApprovalAwareToolCallCoordinator<Continuation>, options: LLMResponseOptions,
): AsyncGenerator<LLMExecutionEvent> {
  if (options.model.endsWith('/external-join')) {
    yield* streamExternalJoinFixture(options);

    return;
  }

  const context = options.toolExecutionContext;

  if (!context || !options.runId)
    throw new Error('The parent fixture requires a Run');

  let state: Continuation | undefined = { stage: 0, workerIds: [], observations: [] };
  const { calls, advanceState, finalStage } = parentScript(options);

  if (options.approvalResumeCheckpoint) {
    state = yield* forwardFixtureToolEvents(toolCalls.resume({
      checkpoint: options.approvalResumeCheckpoint,
      model: options.model,
      selectedTools: options.tools ?? [],
      context,
      abortSignal: options.abortSignal,
    }), state, advanceState);

    if (!state) return;
  }

  for (let turn = 0; turn < 9; turn++) {
    state = await prepareSubagentFixtureRequest(options, state);

    if (state.stage >= finalStage) {
      yield* resumedToolJoinProgress(options);
      yield completedParentFixture(options, state);

      return;
    }

    const continuation: Continuation = { ...state, stage: state.stage + 1 };

    consumeSubagentFixtureRound(options);
    state = yield* forwardFixtureToolEvents(toolCalls.execute({
      runId: options.runId,
      userId: options.userId,
      model: options.model,
      baseMessageCount: options.messages.length,
      selectedTools: options.tools ?? [],
      calls: calls(options.runId, state),
      continuation,
      context,
      abortSignal: options.abortSignal,
    }), state, advanceState);

    if (!state) return;

    await context.beforeModelContinuation?.();
  }

  throw new Error('Deterministic subagent fixture exceeded its turn budget');
}

async function* resumedToolJoinProgress(options: LLMResponseOptions): AsyncGenerator<LLMExecutionEvent> {
  if (!options.model.endsWith('/join') || !options.instructions?.includes('Subagent results follow')) return;

  yield {
    event: 'message.delta',
    type: 'message.delta',
    delta: 'Fixture tool parent resumed with child results.'
  };
  await new Promise<void>(resolve => setTimeout(resolve, 2000));
}

async function* streamExternalJoinFixture(options: LLMResponseOptions): AsyncGenerator<LLMExecutionEvent> {
  const context = options.toolExecutionContext;
  const session = context?.executionSession;

  if (!session) throw new Error('External join fixture requires its protected provider input');

  const messages = await session.prepareRequest({ provider: 'external:subagent-fixture', model: options.model, codecVersion: 1 }, options.messages, {
    contextWindowTokens: 8192,
    reservedOutputTokens: FIXTURE_OUTPUT_TOKENS,
    countTokens: async values => Math.ceil(JSON.stringify(values).length / 4) + 256,
    compact: async () => {
      throw new Error('This deterministic provider does not qualify context compaction');
    },
  });

  await context.onModelUsage?.({ inputTokens: 20, outputTokens: 5 });
  // Aggregate only the actual protected input, including the prior assistant result.
  const observation = messages.flatMap(message => message.content)
    .flatMap(item => item.type === 'text' && 'text' in item ? [item.text] : []).join('\n');

  if (observation.includes('Subagent results follow')) {
    yield {
      event: 'message.delta',
      type: 'message.delta',
      delta: 'Fixture external parent resumed with child results.'
    };
    await new Promise<void>(resolve => setTimeout(resolve, 2000));
    yield completed(options, `Fixture external joined final: ${observation}`);

    return;
  }

  yield {
    event: 'message.delta',
    type: 'message.delta',
    delta: 'Fixture external parent response in progress.'
  };
  await new Promise<void>(resolve => setTimeout(resolve, 2000));
  yield completed(options, 'Fixture external proposed completion without tool calls.');
}

function parentScript({ model, tools }: LLMResponseOptions) {
  const approval = model.endsWith('/approval');
  if (approval && tools?.some(tool => tool.name === 'team_plan'))
    return { calls: teamCalls, advanceState: advanceTeam, finalStage: 5 };
  if (model.endsWith('/control'))
    return { calls: controlCalls, advanceState: advanceControl, finalStage: 8 };

  const parallel = parallelWorkerCount(model);
  return {
    calls: (runId: string, state: Continuation) => nextCalls(runId, state, approval, parallel, model.endsWith('/multiuser')),
    advanceState: advance,
    finalStage: model.endsWith('/join') || parallel > 0 ? 1 : 4,
  };
}

function parallelWorkerCount(model: string): number {
  if (model.endsWith('/parallel-one')) return 1;

  if (model.endsWith('/parallel-ten') || model.endsWith('/multiuser')) return 10;

  return model.endsWith('/parallel') ? 3 : 0;
}

function childFixtureDuration(options: LLMResponseOptions): number {
  const text = latestUserText(options);

  if (text.startsWith('external-join-delay')) return 3000;

  if (options.model.endsWith('/multiuser')) {
    const worker = Number(/worker-(\d+)/.exec(text)?.[1] ?? 0);

    return 100 + (worker % 4) * 150;
  }

  return 750;
}

function completedParentFixture(options: LLMResponseOptions, state: Continuation): LLMExecutionEvent {
  const joined = options.instructions?.includes('Subagent results follow') ? options.instructions : '';

  return completed(options, `Fixture parent final: ${state.observations.join('\n')}\n${joined}`);
}

async function* forwardFixtureToolEvents(
  events: AsyncIterable<ApprovalToolCallEvent<Continuation>>, state: Continuation, advanceState: typeof advance,
): AsyncGenerator<LLMExecutionEvent, Continuation | undefined> {
  for await (const event of events) {
    if (event.kind === 'completed') {
      state = advanceState(event.continuation, event.outcomes);
    } else if (event.kind === 'tool_invocation') {
      yield invocationEvent(event.toolInvocation);
    } else {
      yield event.event;

      return;
    }
  }

  return state;
}

function controlCalls(runId: string, state: Continuation): ProviderToolCall[] {
  const providerCallId = `${runId}:control:${state.stage}`;
  const subagentId = state.workerIds[0];

  if (state.stage === 0) return [{
    providerCallId,
    toolName: 'subagent_spawn',
    arguments: { name: 'Control checker', task: 'Fixture control initial task' }
  }];

  if (state.stage === 2) {
    const inspected = JSON.parse(state.observations.at(-1)!);

    return [{
      providerCallId,
      toolName: 'subagent_stop',
      arguments: { subagentId, runId: inspected.activity.liveRun.runId }
    }];
  }

  if (state.stage === 4) return [{
    providerCallId,
    toolName: 'subagent_message',
    arguments: { subagentId, task: 'Fixture control follow-up task' }
  }];

  if (state.stage === 5) return [{ providerCallId, toolName: 'subagent_wait', arguments: { subagentIds: state.workerIds } }];

  if (state.stage === 7) return [{ providerCallId, toolName: 'subagent_wait', arguments: { subagentIds: state.workerIds } }];

  return [{ providerCallId, toolName: 'subagent_inspect', arguments: { subagentId, limit: 4 } }];
}

function advanceControl(state: Continuation, outcomes: readonly ProviderToolCallOutcome[]): Continuation {
  if (state.stage === 1) return advance(state, outcomes);

  if (outcomes.some(outcome => outcome.status !== 'completed')) throw new Error('A deterministic worker control tool failed');

  if (state.stage === 3 && outcomes.some(outcome => !isObject(outcome.output) || outcome.output.workerState !== 'open'))
    throw new Error('Stopping the current turn must preserve the open worker');

  return {
    ...state,
    observations: [...state.observations, ...outcomes.map(outcome => JSON.stringify(outcome.output))]
  };
}

function pauseUntilCancelled(options: LLMResponseOptions): Promise<void> {
  return new Promise(resolve => {
    const finish = () => {
      clearTimeout(timer);
      options.abortSignal?.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, 15_000);

    options.abortSignal?.addEventListener('abort', finish, { once: true });

    if (options.abortSignal?.aborted) finish();
  });
}

function nextCalls(runId: string, state: Continuation, approval: boolean, parallel: number, multiuser = false): ProviderToolCall[] {
  if (state.stage === 0) {
    let tasks = ['alpha', 'beta'];

    if (parallel === 10 || parallel === 1) tasks = Array.from({ length: parallel }, (_, index) => `worker-${index + 1}`);
    else if (parallel) tasks = ['alpha', 'beta', 'gamma'];

    let prefix = '';

    if (approval) prefix = 'approval ';
    else if (parallel) prefix = 'parallel ';

    const taskSuffix = multiuser ? ` root-${runId}` : '';

    return tasks.map(task => ({
      providerCallId: `${runId}:spawn:${task}`,
      toolName: 'subagent_spawn',
      arguments: { name: `Fixture ${prefix}${task}`, task: `Fixture ${prefix}${task} initial task${taskSuffix}` },
    }));
  }

  if (state.stage === 2)
    return [{
      providerCallId: `${runId}:followup`,
      toolName: 'subagent_message',
      arguments: { subagentId: state.workerIds[0], task: 'Fixture alpha follow-up task' }
    }];

  return [{
    providerCallId: `${runId}:wait:${state.stage}`,
    toolName: 'subagent_wait',
    arguments: { subagentIds: state.workerIds }
  }];
}

async function* approvalChild(
  toolCalls: ApprovalAwareToolCallCoordinator<Continuation>, options: LLMResponseOptions,
): AsyncGenerator<LLMExecutionEvent> {
  const context = options.toolExecutionContext;

  if (!context) throw new Error('The approval child requires its durable execution context');

  if (!options.approvalResumeCheckpoint) {
    await prepareSubagentFixtureRequest(options, { stage: 0, workerIds: [], observations: [] });
    consumeSubagentFixtureRound(options);
  }

  const stream = options.approvalResumeCheckpoint
    ? toolCalls.resume({
      checkpoint: options.approvalResumeCheckpoint,
      model: options.model,
      selectedTools: options.tools ?? [],
      context,
      abortSignal: options.abortSignal
    })
    : toolCalls.execute({
      runId: options.runId!,
      userId: options.userId,
      model: options.model,
      baseMessageCount: options.messages.length,
      selectedTools: options.tools ?? [],
      continuation: { stage: 1, workerIds: [], observations: [] },
      context,
      abortSignal: options.abortSignal,
      calls: [
        {
          providerCallId: `${options.runId}:safe`,
          toolName: 'approval_safe_context_lookup',
          arguments: { topic: 'Fixture approval context' }
        },
        {
          providerCallId: `${options.runId}:calculator`,
          toolName: 'approval_required_calculator',
          arguments: { left: 77, right: 3, operation: 'add' }
        },
      ]
    });

  for await (const event of stream) {
    if (event.kind === 'completed') {
      await context.beforeModelContinuation?.();
      await prepareSubagentFixtureRequest(options, event.continuation);
      yield completed(options, `Fixture approval child result: ${JSON.stringify(event.outcomes)}`);
    } else if (event.kind === 'tool_invocation') {
      yield invocationEvent(event.toolInvocation);
    } else {
      yield event.event;
    }
  }
}

function advance(state: Continuation, outcomes: readonly ProviderToolCallOutcome[]): Continuation {
  if (outcomes.some(outcome => outcome.status !== 'completed'))
    throw new Error(`Deterministic fixture tool failed: ${JSON.stringify(outcomes)}`);

  if (state.stage === 1) {
    const workerIds = outcomes.map(outcome => {
      if (!isObject(outcome.output) || typeof outcome.output.id !== 'string')
        throw new Error('Subagent spawn did not return a worker identity');

      return outcome.output.id;
    });

    return { ...state, workerIds };
  }

  if (state.stage === 2 || state.stage === 4)
    return {
      ...state,
      observations: [...state.observations, ...outcomes.map(outcome => JSON.stringify(outcome.output))]
    };

  return state;
}

function latestUserText(options: LLMResponseOptions): string {
  return [...options.messages].reverse().find(message => message.role === 'user')?.content
    .filter(item => item.type === 'text').map(item => 'text' in item ? item.text : '').join('\n') ?? '';
}

function completed(options: LLMResponseOptions, text: string): LLMExecutionEvent {
  return {
    event: 'message.completed',
    type: 'message.completed',
    message: {
      role: 'assistant',
      conversationId: options.conversationId ?? undefined,
      content: [{ type: 'text', text }]
    }
  };
}

function invocationEvent(toolInvocation: ToolInvocationContentItem): LLMExecutionEvent {
  return {
    event: 'message.tool_invocation.updated',
    type: 'message.tool_invocation.updated',
    toolInvocation
  };
}

function isObject(value: RunApprovalJsonValue | undefined): value is Record<string, RunApprovalJsonValue> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isStringArray(value: RunApprovalJsonValue | undefined): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string');
}
