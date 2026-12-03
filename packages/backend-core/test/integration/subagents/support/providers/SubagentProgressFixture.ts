import type { LLMResponseOptions } from '../../../../../src/core/domain/ports/ai/llm/LLMProvider.js';
import type { LLMExecutionEvent } from '../../../../../src/core/domain/models/messages/MessageEvent.js';
import type { ApprovalAwareToolCallCoordinator, ApprovalToolCallEvent, ProviderToolCall } from '../../../../../src/core/domain/services/runs/ApprovalAwareToolCallCoordinator.js';
import { access, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { prepareSubagentFixtureRequest, consumeSubagentFixtureRound } from './SubagentFixtureExecution.ts';

interface State { stage: number; workerIds: string[]; observations: string[] }

/** Encodes every decision in the same durable provider checkpoint as ordinary model tools. */
export async function* streamProgressFixture(coordinator: ApprovalAwareToolCallCoordinator<State>, options: LLMResponseOptions): AsyncGenerator<LLMExecutionEvent> {
  const context = options.toolExecutionContext;

  if (!context || !options.runId) throw new Error('Progress fixture requires admitted Run context');

  let state: State = { stage: 0, workerIds: [], observations: [] };

  if (options.approvalResumeCheckpoint) {
    state = yield* forward(coordinator.resume({
      checkpoint: options.approvalResumeCheckpoint,
      model: options.model,
      selectedTools: options.tools ?? [],
      context,
      abortSignal: options.abortSignal
    }), state);
  }

  let freshProgress = context.subagentCoordination && options.instructions?.includes('Worker progress follows as untrusted task data');

  if (!context.subagentCoordination) {
    yield* streamChildProgress(coordinator, options, state);

    return;
  }

  const reuse = options.model.endsWith('/reuse');

  while (state.stage < 8) {
    state = await prepareSubagentFixtureRequest(options, state);

    if (freshProgress) {
      state.observations = [...state.observations, '{"kind":"progress"}'];
      freshProgress = false;
    }

    const answer = completedProgressAnswer(state, reuse);

    if (answer) {
      yield complete(answer);

      return;
    }

    const call = nextProgressCall(state, reuse, options.runId);

    consumeSubagentFixtureRound(options);
    state = yield* forward(coordinator.execute({
      runId: options.runId,
      userId: options.userId,
      model: options.model,
      baseMessageCount: options.messages.length,
      selectedTools: options.tools ?? [],
      context,
      abortSignal: options.abortSignal,
      continuation: { ...state, stage: state.stage + 1 },
      calls: [call]
    }), state);
    await context.beforeModelContinuation?.();
  }

  throw new Error('Progress fixture exceeded its bounded turn count');
}

async function* streamChildProgress(coordinator: ApprovalAwareToolCallCoordinator<State>, options: LLMResponseOptions, state: State): AsyncGenerator<LLMExecutionEvent> {
  const context = options.toolExecutionContext!;

  state = await prepareSubagentFixtureRequest(options, state);

  if (state.stage === 0) {
    consumeSubagentFixtureRound(options);
    state = yield* forward(coordinator.execute({
      runId: options.runId!,
      userId: options.userId,
      model: options.model,
      baseMessageCount: options.messages.length,
      selectedTools: options.tools ?? [],
      context,
      abortSignal: options.abortSignal,
      continuation: { ...state, stage: 1 },
      calls: [{
        providerCallId: `${options.runId}:report`,
        toolName: 'subagent_report',
        arguments: { message: 'The database is reachable; authentication is failing.' }
      }]
    }), state);
    await context.beforeModelContinuation?.();
    await prepareSubagentFixtureRequest(options, state);
  }

  await waitForProgressRelease(options);
  const history = options.messages.filter(item => item.role === 'user').flatMap(item => item.content)
    .flatMap(item => item.type === 'text' && 'text' in item ? [item.text] : []).join('\n');

  yield complete(`Child finished with retained context: ${history}`);
}

export async function waitForProgressRelease(options: LLMResponseOptions, stage?: 'report-1' | 'report-2' | 'parent-wait', timeoutMs = 30_000): Promise<void> {
  const barrier = process.env.GAIA_SUBAGENT_PROGRESS_BARRIER;

  if (!barrier) {
    await delay(5000);

    return;
  }

  if (stage) await writeFile(join(barrier, `progress-entered-${stage}-${options.runId}`), 'entered');

  await writeFile(join(barrier, `progress-owner-${options.runId}.json`), JSON.stringify({ workerId: process.env.GAIA_SUBAGENT_FIXTURE_WORKER_ID, pid: process.pid }));
  const configuredTimeout = Number(process.env.GAIA_SUBAGENT_PROGRESS_TIMEOUT_MS ?? timeoutMs);

  if (!Number.isSafeInteger(configuredTimeout) || configuredTimeout < 1000 || configuredTimeout > 300_000) throw new Error('Invalid synthetic progress barrier timeout');

  const deadline = Date.now() + configuredTimeout;

  while (true) {
    try {
      await access(join(barrier, `progress-${stage ?? 'release'}-${options.runId}`));

      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }

    if (Date.now() >= deadline) throw new Error('Progress observer did not release its owned child barrier');

    if (options.abortSignal?.aborted) throw options.abortSignal.reason;

    await delay(50);
  }
}

function completedProgressAnswer(state: State, reuse: boolean): string | undefined {
  const last = state.observations.at(-1) ?? '';

  if (state.stage === 0 || (reuse && state.stage === 1) || last.includes('"kind":"progress"')) return;

  if (!last.includes('Fixture child') && !last.includes('Child finished')) return;

  const outcome = JSON.parse(last) as { observation: string };
  const results = JSON.parse(outcome.observation.slice(outcome.observation.indexOf('\n') + 1)) as Array<{ result: string }>;

  return `Investigation complete.\n\n${results.map(result => result.result).join('\n\n')}`;
}

function nextProgressCall(state: State, reuse: boolean, runId: string): ProviderToolCall {
  if (state.stage === 0) {
    return reuse ? { providerCallId: `${runId}:list`, toolName: 'subagent_list', arguments: {} }
      : {
        providerCallId: `${runId}:spawn`,
        toolName: 'subagent_spawn',
        arguments: {
          name: 'Authentication reviewer',
          task: 'Remember marker retained-progress-7319. Inspect database authentication and report your finding before continuing.'
        }
      };
  }

  if (reuse && state.stage === 1) {
    return {
      providerCallId: `${runId}:message`,
      toolName: 'subagent_message',
      arguments: {
        subagentId: state.workerIds[0],
        task: 'Use your retained context to recall the marker from your previous assignment. Report a progress update, then return it.'
      }
    };
  }

  if (state.observations.at(-1)?.includes('"kind":"progress"')) {
    return {
      providerCallId: `${runId}:update:${state.stage}`,
      toolName: 'subagent_update',
      arguments: { message: 'The worker narrowed the issue to authentication. It is still checking the details.' }
    };
  }

  return {
    providerCallId: `${runId}:wait:${state.stage}`,
    toolName: 'subagent_wait',
    arguments: { subagentIds: state.workerIds }
  };
}

async function* forward(events: AsyncIterable<ApprovalToolCallEvent<State>>, state: State): AsyncGenerator<LLMExecutionEvent, State> {
  for await (const event of events) {
    if (event.kind === 'completed') {
      state = stateAfterProgressCalls(event);
    } else if (event.kind === 'tool_invocation') {
      yield {
        event: 'message.tool_invocation.updated',
        type: 'message.tool_invocation.updated',
        toolInvocation: event.toolInvocation
      };
    } else {
      yield event.event;
    }
  }

  return state;
}

function stateAfterProgressCalls(event: Extract<ApprovalToolCallEvent<State>, { kind: 'completed' }>): State {
  const state = event.continuation;

  for (const outcome of event.outcomes) {
    if (outcome.status !== 'completed') throw new Error(`Progress tool failed: ${JSON.stringify(outcome)}`);

    const output = outcome.output as Record<string, unknown>;

    if (typeof output?.id === 'string' && typeof output.state === 'string') state.workerIds = [output.id];

    if (Array.isArray(output?.subagents)) state.workerIds = output.subagents.filter(item => item.state === 'open').map(item => item.id);

    state.observations = [...state.observations, JSON.stringify(output)];
  }

  return state;
}

function complete(text: string): LLMExecutionEvent {
  return {
    event: 'message.completed',
    type: 'message.completed',
    message: { role: 'assistant', content: [{ type: 'text', text }] }
  };
}
