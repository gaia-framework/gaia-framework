import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import type { LLMProviderFactoryRegistration } from '../../../src/core/domain/ports/ai/llm/LLMProviderFactory.js';
import type { LLMResponseOptions } from '../../../src/core/domain/ports/ai/llm/LLMProvider.js';
import type { ApprovalAwareToolCallCoordinator, ApprovalToolCallEvent } from '../../../src/core/domain/services/runs/ApprovalAwareToolCallCoordinator.js';
import type { LLMExecutionEvent } from '../../../src/core/domain/models/messages/MessageEvent.js';
import type { RunApprovalJsonValue } from '../../../src/core/domain/models/runs/RunApproval.js';
import type { ToolSpec } from '../../../src/core/infrastructure/ai/tools/base/ToolSpec.js';
import { isWorkspaceFault, waitAtFaultBoundary, workspaceFaultCall, type FullRunFaultScenario } from './FullRunFaultScenario.ts';

interface FixtureState {
  next: number;
  total: number;
  scenario: 'rounds' | 'approval' | 'cancel' | 'compaction' | 'uncertain' | 'restart' | 'crash' | 'large' | 'workspace' | 'workspace-later' | 'workspace-approval' | 'workspace-gui-denied' | 'result-discovery' | FullRunFaultScenario;
  tokens?: number;
  workspaceId?: string;
  retainedHome?: boolean;
  resultReference?: { runId: string; checkpointId: string; providerCallId: string };
}

export const resultReferences = new Map<string, { checkpointId: string; providerCallId: string }>();
export const workspaceResults = new Map<string, Array<{ round: number; toolName: string; output: unknown; resumed: boolean }>>();

let releaseWorkspace: () => void = () => {};
const workspaceReady = new Promise<void>(resolve => { releaseWorkspace = resolve; });

export function markWorkspaceReady(): void {
  releaseWorkspace();
}

export const calls = new Map<string, number[]>();

async function* stream(toolCalls: ApprovalAwareToolCallCoordinator<FixtureState>, options: LLMResponseOptions): AsyncGenerator<LLMExecutionEvent> {
  const context = options.toolExecutionContext;
  const session = context?.executionSession;
  assert(options.runId && context && session);

  const text = options.messages.at(-1)?.content.find(item => item.type === 'text');
  assert(text?.type === 'text');

  let state = JSON.parse(text.text) as FixtureState;

  if (state.scenario.startsWith('workspace')) await workspaceReady;

  if (options.approvalResumeCheckpoint) {
    const resumed = yield* relayToolEvents(toolCalls.resume({
      checkpoint: options.approvalResumeCheckpoint,
      model: options.model,
      selectedTools: options.tools ?? [],
      context,
      abortSignal: options.abortSignal,
    }), options.runId, true);

    if (!resumed) return;

    state = { ...resumed, next: resumed.next + 1 };
  }

  while (true) {
    [state] = await session.prepareRequest({ provider: 'external:durable-fixture', model: options.model, codecVersion: 1 }, [state], {
      contextWindowTokens: 3000,
      reservedOutputTokens: 100,
      countTokens: items => Promise.resolve(100 + (items[0].tokens ?? 0)),
      compact: items => Promise.resolve([{ ...items[0], tokens: 0 }]),
    });

    await waitAtFaultBoundary(state, options.runId, options.abortSignal);
    await waitAtRestartBoundary(state, options.runId, options.abortSignal);

    if (state.next >= state.total) break;

    session.toolRoundBudget.consume();
    const call = fixtureCall(state);

    const completed = yield* relayToolEvents(toolCalls.execute({
      runId: options.runId,
      userId: options.userId,
      model: options.model,
      baseMessageCount: 0,
      selectedTools: options.tools ?? [],
      calls: [{
        providerCallId: `${options.runId}:${state.next}`,
        toolName: call.name,
        arguments: call.arguments,
      }],
      continuation: state,
      context,
      abortSignal: options.abortSignal,
    }), options.runId);

    if (!completed) return;

    state = { ...state, next: state.next + 1, tokens: (state.tokens ?? 0) + 300 };
  }

  yield {
    type: 'message.completed',
    event: 'message.completed',
    message: {
      role: 'assistant',
      content: [{ type: 'text', text: state.scenario === 'workspace-gui-denied'
        ? 'GUI request refused before execution.' : `Completed ${state.total} rounds.` }],
    },
  };
}

async function waitAtRestartBoundary(state: FixtureState, runId: string, signal?: AbortSignal | null): Promise<void> {
  const completedBoundary = state.scenario === 'restart' && state.next === 1
    || state.scenario === 'workspace' && state.next === 4;
  if (completedBoundary && process.env.GAIA_FIXTURE_RESTARTED !== 'true') {
    process.send?.({ kind: 'boundary', runId });
    await delay(30_000, undefined, { signal: signal ?? undefined });
  }
}

function fixtureCall(state: FixtureState): { name: string; arguments: RunApprovalJsonValue } {
  if (isWorkspaceFault(state.scenario)) return workspaceFaultCall(state);
  if (state.scenario === 'workspace-gui-denied') return { name: 'workspace_gui_run_start', arguments: {} };
  if (state.scenario === 'workspace-approval') return workspaceApprovalCall(state);
  if (state.scenario === 'workspace-later') {
    assert(state.workspaceId, 'Later Run must receive an explicitly attached workspace');
    const runId = state.workspaceId;
    const steps: Array<{ name: string; arguments: RunApprovalJsonValue }> = [
      { name: 'workspace_list_files', arguments: { runId, path: '.' } },
      { name: 'workspace_read_file', arguments: { runId, path: 'counter.txt' } },
      { name: 'workspace_exec', arguments: { runId, command: readWorkspaceStateCommand(state) } },
    ];
    assert(steps[state.next], 'Unknown attached workspace fixture step');
    return steps[state.next];
  }
  if (state.scenario === 'result-discovery' && state.next > 0) {
    return resultDiscoveryCall(state);
  }

  if (state.scenario !== 'workspace') {
    return fixtureStepCall(state);
  }

  const runId = state.workspaceId ?? '';
  const steps = [
    { name: 'workspace_run_start', arguments: {} },
    { name: 'workspace_exec', arguments: { runId, command: 'mkdir -p project artifacts' } },
    { name: 'workspace_cd', arguments: { runId, path: 'project' } },
    { name: 'workspace_exec', arguments: { runId, command: writeWorkspaceStateCommand(state) } },
    { name: 'workspace_read_file', arguments: { runId, path: 'counter.txt' } },
    { name: 'workspace_exec', arguments: { runId, command: readWorkspaceStateCommand(state) } },
    { name: 'workspace_artifacts_publish', arguments: { runId, artifacts: [{ path: 'artifacts/result.txt' }] } },
    { name: 'workspace_run_status', arguments: { runId } },
  ];
  const step = steps[state.next];
  assert(step, 'Unknown workspace fixture step');
  assert(state.next === 0 || state.workspaceId, 'Workspace continuation must retain its workspace identity');

  return step as { name: string; arguments: RunApprovalJsonValue };
}

function writeWorkspaceStateCommand(state: FixtureState): string {
  const command = String.raw`printf 'once\n' >> counter.txt; printf 'persisted workspace bytes' > ../artifacts/result.txt; cat counter.txt`;
  if (!state.retainedHome) return command;
  return command + String.raw`; test "$HOME" = /workspace-home && printf 'retained workload home bytes\n' > "$HOME/qualification-home.txt"`;
}

function readWorkspaceStateCommand(state: FixtureState): string {
  const command = 'pwd; cat counter.txt; cat ../artifacts/result.txt';
  if (!state.retainedHome) return command;
  return command + '; test "$HOME" = /workspace-home && cat "$HOME/qualification-home.txt"';
}

function fixtureStepCall(state: FixtureState): { name: string; arguments: RunApprovalJsonValue } {
  return {
    name: state.scenario === 'approval' && state.next === 2 ? 'fixture_approve' : 'fixture_step',
    arguments: { round: state.next, scenario: state.scenario },
  };
}

function workspaceApprovalCall(state: FixtureState): { name: string; arguments: RunApprovalJsonValue } {
  if (state.next === 0) return { name: 'workspace_run_start', arguments: {} };
  assert(state.workspaceId, 'Native approval continuation must retain the workspace identity');
  if (state.next === 1) return { name: 'workspace_write_file', arguments: {
    runId: state.workspaceId, path: 'approved.txt', content: 'owner approved native workspace bytes\n',
  } };
  assert.equal(state.next, 2);

  return { name: 'workspace_read_file', arguments: { runId: state.workspaceId, path: 'approved.txt' } };
}

function resultDiscoveryCall(state: FixtureState): { name: string; arguments: RunApprovalJsonValue } {
  if (state.next === 1) return { name: 'run_tool_result_list', arguments: { limit: 1 } };

  assert(state.resultReference, 'Discovery must recover the original reference before reading');

  return { name: 'run_tool_result_read', arguments: state.resultReference };
}

function recordResultDiscovery(state: FixtureState, output: unknown, runId: string): void {
  if (state.next === 1) {
    const page = output as { results: Array<{ runId: string; checkpointId: string; providerCallId: string }> };
    assert.equal(page.results.length, 1);
    const found = page.results[0];
    assert.equal(found.runId, runId);
    assert.equal(found.providerCallId, `${runId}:0`);
    state.resultReference = { runId: found.runId, checkpointId: found.checkpointId, providerCallId: found.providerCallId };
  }

  if (state.next === 2) {
    const page = output as { content: string; hasMore: boolean };
    assert.equal(page.hasMore, false);
    assert.deepEqual(JSON.parse(page.content), { round: 0, value: 'recorded' });
  }
}

function recordWorkspaceResult(state: FixtureState, output: unknown, runId: string, resumed: boolean): void {
  const call = fixtureCall(state);

  if ((state.scenario === 'workspace' || state.scenario === 'workspace-approval' || isWorkspaceFault(state.scenario)) && state.next === 0) {
    const created = output as { runId: string };
    assert(typeof created.runId === 'string');
    state.workspaceId = created.runId;
  }

  if (!resumed) process.send?.({ kind: 'tool', runId, round: state.next });
  process.send?.({ kind: 'workspace-result', runId, round: state.next, toolName: call.name, output, resumed });
}

async function* relayToolEvents(
  events: AsyncIterable<ApprovalToolCallEvent<FixtureState>>,
  runId: string,
  resumed = false,
): AsyncGenerator<LLMExecutionEvent, FixtureState | undefined> {
  for await (const event of events) {
    if (event.kind === 'tool_invocation') {
      yield { type: 'message.tool_invocation.updated', event: 'message.tool_invocation.updated', toolInvocation: event.toolInvocation };
    }

    if (event.kind === 'approval_required') {
      yield event.event;
      return;
    }

    if (event.kind === 'completed') {
      if (event.continuation.scenario === 'workspace-gui-denied') {
        assert.equal(event.outcomes.length, 1);
        assert.equal(event.outcomes[0].status, 'failed');
        return event.continuation;
      }
      assert(event.outcomes.every(outcome => outcome.status === 'completed'));
      recordFixtureOutcome(event.continuation, event.outcomes[0].output, runId, resumed);

      return event.continuation;
    }
  }
}

function recordFixtureOutcome(state: FixtureState, value: unknown, runId: string, resumed: boolean): void {
  if (isWorkspaceFault(state.scenario)) {
    recordWorkspaceResult(state, value, runId, resumed);
    return;
  }
  switch (state.scenario) {
    case 'result-discovery':
      recordResultDiscovery(state, value, runId);
      break;
    case 'workspace':
    case 'workspace-later':
    case 'workspace-approval':
      recordWorkspaceResult(state, value, runId, resumed);
      break;
    case 'large': {
      const output = value as { truncated: boolean; reference: { checkpointId: string; providerCallId: string } };
      assert.equal(output.truncated, true, 'Model-facing large results must be bounded');
      process.send?.({ kind: 'result-reference', runId, ...output.reference });
      break;
    }
  }
}

export const durableProvider: LLMProviderFactoryRegistration<FixtureState> = {
  id: 'durable-fixture',
  toolApprovals: {
    continuationCodec: {
      version: 1,
      encode: state => [state as unknown as RunApprovalJsonValue],
      decode: items => items[0] as unknown as FixtureState,
    },
  },
  create: ({ toolCalls }) => ({
    id: 'durable-fixture',
    getModels: () => Promise.resolve([{
      id: 'durable-fixture/actions',
      providerModel: 'durable-fixture/actions',
      displayName: 'Durable fixture',
      provider: 'Fixture',
      type: 'llm',
      maxContextLength: 32768,
    }]),
    isValidModel: model => Promise.resolve(model === 'durable-fixture/actions'),
    getResponse: () => Promise.reject(new Error('Use streaming fixture')),
    async *getResponseStream(options) {
      try {
        yield* stream(toolCalls, options);
      } catch (error) {
        if (error instanceof Error && !['RunRecoveryRequiredError', 'AbortError'].includes(error.name)) {
          console.error('Deterministic provider failed', error);
        }

        throw error;
      }
    },
  }),
};

export const durableTool: ToolSpec = {
  id: 'durable-fixture-tool',
  isEnabled: true,
  description: 'Isolated deterministic durable Run acceptance tool',
  functions: ['fixture_step', 'fixture_approve'].map(name => ({
    schema: {
      name,
      description: 'Record a deterministic tool round',
      parameters: {
        type: 'object',
        properties: { round: { type: 'integer' }, scenario: { type: 'string' } },
        required: ['round', 'scenario'],
      },
    },
    approval: { mode: name === 'fixture_approve' ? 'always' : 'allow' },
    async handler(args: { round: number; scenario: string }, _userId, _conversationId, context) {
      assert(context?.runId);

      const previous = calls.get(context.runId) ?? [];
      assert(!previous.includes(args.round), 'A completed invocation must not run twice');
      calls.set(context.runId, [...previous, args.round]);
      process.send?.({ kind: 'tool', runId: context.runId, round: args.round });

      if (args.scenario === 'uncertain') throw new Error('Simulated disconnect after the action side effect');
      if (args.scenario === 'cancel' || args.scenario === 'crash') await delay(30_000, undefined, { signal: context.abortSignal });

      return { round: args.round, value: args.scenario === 'large' ? 'x'.repeat(40_000) : 'recorded' };
    },
  })),
};
