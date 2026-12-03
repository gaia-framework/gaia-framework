import type { LLMResponseOptions } from '../../../../../src/core/domain/ports/ai/llm/LLMProvider.js';
import type { LLMExecutionEvent } from '../../../../../src/core/domain/models/messages/MessageEvent.js';
import type { ApprovalAwareToolCallCoordinator, ApprovalToolCallEvent, ProviderToolCall, ProviderToolCallOutcome } from '../../../../../src/core/domain/services/runs/ApprovalAwareToolCallCoordinator.js';
import { waitForProgressRelease } from './SubagentProgressFixture.ts';
import { prepareSubagentFixtureRequest, consumeSubagentFixtureRound } from './SubagentFixtureExecution.ts';

interface State { stage: number; workerIds: string[]; observations: string[] }
interface Report { id: string; subagentId: string; childRunId: string; parentRunId: string; sequence: number; message: string }
interface ChildResult { runId: string; status: string; result: string }
export const concurrentProgressLabels = ['Atlas', 'Boreal', 'Cedar'] as const;

/** Test-only model: ordinary durable tool batches carry all workflow state across process replacement. */
export async function* streamConcurrentProgressFixture(coordinator: ApprovalAwareToolCallCoordinator<State>, options: LLMResponseOptions): AsyncGenerator<LLMExecutionEvent> {
  if (!options.runId || !options.toolExecutionContext) throw new Error('Concurrent progress requires admitted Run context');

  let state: State = { stage: 0, workerIds: [], observations: [] };

  if (options.approvalResumeCheckpoint) {
    state = yield* forward(coordinator.resume({
      checkpoint: options.approvalResumeCheckpoint,
      model: options.model,
      selectedTools: options.tools ?? [],
      context: options.toolExecutionContext,
      abortSignal: options.abortSignal
    }), state);
  }

  if (!options.toolExecutionContext.subagentCoordination) {
    yield* childProgress(coordinator, options, state);

    return;
  }

  const freshReports = jsonLines(options.instructions).filter(isReportArray).map(reports => JSON.stringify({ reports }));

  while (state.stage < 32) {
    state = await prepareSubagentFixtureRequest(options, state);
    state.observations.push(...freshReports.splice(0));

    if (state.stage === 1) await waitForProgressRelease(options, 'parent-wait', 120_000);

    const pending = pendingReports(state);
    const results = completedResults(state, options.instructions);

    if (results.length === concurrentProgressLabels.length && !pending.length) {
      yield complete(`All concurrent tasks finished.\n${results.map(result => result.result).sort((left, right) => left.localeCompare(right)).join('\n')}`);

      return;
    }

    let calls: ProviderToolCall[];
    const next = { ...state, stage: state.stage + 1, observations: [...state.observations] };

    if (state.stage === 0) {
      calls = concurrentProgressLabels.map(label => ({
        providerCallId: `${options.runId}:spawn:${label}`,
        toolName: 'subagent_spawn',
        arguments: {
          name: `Component ${label} reviewer`,
          task: `Attribution task ${label}: check your assigned component and report two distinct milestones before completing.`
        }
      }));
    } else if (pending.length) {
      next.observations.push(JSON.stringify({ summarizedReportIds: pending.map(report => report.id) }));
      calls = [{
        providerCallId: `${options.runId}:update:${state.stage}`,
        toolName: 'subagent_update',
        arguments: { message: pending.map(report => `Progress from ${taskLabel(state, report.subagentId)}: ${report.message}`).join('\n\n') }
      }];
    } else {
      calls = [{
        providerCallId: `${options.runId}:wait:${state.stage}`,
        toolName: 'subagent_wait',
        arguments: { subagentIds: state.workerIds }
      }];
    }

    consumeSubagentFixtureRound(options);
    state = yield* forward(coordinator.execute({
      runId: options.runId,
      userId: options.userId,
      model: options.model,
      baseMessageCount: options.messages.length,
      selectedTools: options.tools ?? [],
      context: options.toolExecutionContext,
      abortSignal: options.abortSignal,
      continuation: next,
      calls
    }), state);
    await options.toolExecutionContext.beforeModelContinuation?.();
  }

  throw new Error('Concurrent progress fixture exceeded its bounded tool batches');
}

async function* childProgress(coordinator: ApprovalAwareToolCallCoordinator<State>, options: LLMResponseOptions, state: State): AsyncGenerator<LLMExecutionEvent> {
  const assignment = options.messages.filter(message => message.role === 'user').flatMap(message => message.content)
    .flatMap(item => item.type === 'text' && 'text' in item ? [item.text] : []).join('\n');
  const label = concurrentProgressLabels.find(candidate => assignment.includes(`Attribution task ${candidate}:`));

  if (!label) throw new Error('Concurrent child requires its explicit task label');

  while (state.stage < 2) {
    state = await prepareSubagentFixtureRequest(options, state);
    const ordinal = state.stage + 1;

    await waitForProgressRelease(options, ordinal === 1 ? 'report-1' : 'report-2', 120_000);
    consumeSubagentFixtureRound(options);
    state = yield* forward(coordinator.execute({
      runId: options.runId!,
      userId: options.userId,
      model: options.model,
      baseMessageCount: options.messages.length,
      selectedTools: options.tools ?? [],
      context: options.toolExecutionContext!,
      abortSignal: options.abortSignal,
      continuation: { ...state, stage: ordinal },
      calls: [{
        providerCallId: `${options.runId}:report:${ordinal}`,
        toolName: 'subagent_report',
        arguments: { message: `${label} milestone ${ordinal}: ${ordinal === 1 ? 'component reached' : 'component verified'}; work continues.` },
      }]
    }), state);
    await options.toolExecutionContext?.beforeModelContinuation?.();
  }

  await waitForProgressRelease(options, undefined, 120_000);
  await prepareSubagentFixtureRequest(options, state);
  yield complete(`${label} task complete after both milestones.`);
}

function pendingReports(state: State): Report[] {
  const values = state.observations.map(value => JSON.parse(value) as { reports?: Report[]; summarizedReportIds?: string[] });
  const summarized = new Set(values.flatMap(value => value.summarizedReportIds ?? []));

  return [...new Map(values.flatMap(value => value.reports ?? []).map(report => [report.id, report])).values()]
    .filter(report => !summarized.has(report.id));
}

function taskLabel(state: State, subagentId: string): string {
  const worker = state.observations.map(value => JSON.parse(value) as { id?: string; task?: string })
    .find(value => value.id === subagentId);
  const label = concurrentProgressLabels.find(candidate => worker?.task?.startsWith(`Attribution task ${candidate}:`));

  if (!label) throw new Error(`Progress does not match a spawned task: ${subagentId}`);

  return label;
}

function completedResults(state: State, instructions?: string | null): ChildResult[] {
  const observations = state.observations.map(value => JSON.parse(value) as { observation?: string });
  const results = [...observations.flatMap(value => jsonLines(value.observation)), ...jsonLines(instructions)]
    .filter(isResultArray).flat().filter(result => result.status === 'completed');

  return [...new Map(results.map(result => [result.runId, result])).values()];
}

function jsonLines(text?: string | null): unknown[] {
  return (text ?? '').split('\n').flatMap(line => {
    if (!line.startsWith('[')) return [];

    try {
      return [JSON.parse(line) as unknown];
    } catch {
      return [];
    }
  });
}

function isReportArray(value: unknown): value is Report[] {
  return Array.isArray(value) && value.length > 0 && value.every(item => item && typeof item.id === 'string'
    && typeof item.subagentId === 'string' && typeof item.childRunId === 'string' && typeof item.parentRunId === 'string'
    && typeof item.sequence === 'number' && typeof item.message === 'string');
}

function isResultArray(value: unknown): value is ChildResult[] {
  return Array.isArray(value) && value.length > 0 && value.every(item => item && typeof item.runId === 'string'
    && typeof item.status === 'string' && typeof item.result === 'string');
}

async function* forward(events: AsyncIterable<ApprovalToolCallEvent<State>>, state: State): AsyncGenerator<LLMExecutionEvent, State> {
  for await (const event of events) {
    if (event.kind === 'completed') {
      state = event.continuation;

      for (const outcome of event.outcomes)
        recordOutcome(state, outcome);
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

function recordOutcome(state: State, outcome: ProviderToolCallOutcome): void {
  if (outcome.status !== 'completed') throw new Error(`Concurrent progress tool failed: ${JSON.stringify(outcome)}`);

  const output = outcome.output as { id?: string; state?: string };

  if (output?.id && output.state) state.workerIds = [...new Set([...state.workerIds, output.id])];

  state.observations.push(JSON.stringify(output));
}

function complete(text: string): LLMExecutionEvent {
  return {
    event: 'message.completed',
    type: 'message.completed',
    message: { role: 'assistant', content: [{ type: 'text', text }] }
  };
}
