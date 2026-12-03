import assert from 'node:assert/strict';
import { access, appendFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { LLMProviderFactoryRegistration } from '../../../../../src/core/domain/ports/ai/llm/LLMProviderFactory.js';
import type { LLMResponseOptions } from '../../../../../src/core/domain/ports/ai/llm/LLMProvider.js';
import type { LLMExecutionEvent } from '../../../../../src/core/domain/models/messages/MessageEvent.js';
import type { RunApprovalJsonValue } from '../../../../../src/core/domain/models/runs/RunApproval.js';
import type { ApprovalAwareToolCallCoordinator, ApprovalToolCallEvent, ProviderToolCall } from '../../../../../src/core/domain/services/runs/ApprovalAwareToolCallCoordinator.js';
import { exactArtifactText } from '../../../../acceptance/deployment/SubagentLongevityPolicy.ts';

export const LONGEVITY_MODEL = 'subagent-longevity/controlled';
export const LONGEVITY_MARKER = 'retained-durable-artifact-7319';
// Covers a full hour of canonical tool history without claiming compaction coverage.
export const LONGEVITY_CONTEXT_WINDOW_TOKENS = 131_072;
export interface LongevityState { turn: number; phase: string; workerId: string; workspaceId: string; final: boolean }

export function readLongevityState(value: unknown): LongevityState {
  assert(value && typeof value === 'object');
  const state = value as LongevityState;

  assert(Number.isSafeInteger(state.turn) && state.turn >= 0 && typeof state.phase === 'string'
    && typeof state.workerId === 'string' && typeof state.workspaceId === 'string' && typeof state.final === 'boolean');

  return { ...state };
}

export function assertLongevityPreparedState(expected: LongevityState, prepared: unknown): LongevityState {
  const state = readLongevityState(prepared);

  assert.deepEqual(state, expected, 'Restored working input must preserve canonical turn, phase and worker/workspace identity');

  return state;
}

export function longevityWaitCompleted(output: Record<string, unknown>): boolean {
  if (output.kind !== 'completed') return false;

  assert(Array.isArray(output.pendingChildRunIds) && output.pendingChildRunIds.length === 0,
    'A completed wait still claims pending child assignments');
  assert(typeof output.observation === 'string' && output.observation.includes('\n'),
    'A completed wait requires canonical child outcomes');
  let outcomes: unknown;

  try {
    outcomes = JSON.parse(output.observation.slice(output.observation.indexOf('\n') + 1));
  }
  catch {
    assert.fail('A completed wait requires canonical child outcomes');
  }

  assert(Array.isArray(outcomes) && outcomes.some(result => result && typeof result === 'object'
    && result.status === 'completed' && typeof result.result === 'string'
    && result.result.includes(`Longevity child completed ${LONGEVITY_MARKER}`)),
    'Controlled child assignments settled without the canonical success result');

  return true;
}

/** No vendor traffic, elapsed-time exit, in-memory workflow decision, or synthetic renewal. */
export const subagentDurableLongevityProvider: LLMProviderFactoryRegistration<LongevityState> = {
  id: 'subagent-longevity',
  toolApprovals: {
    continuationCodec: {
      version: 1,
      encode: state => [readLongevityState(state) as unknown as RunApprovalJsonValue],
      decode: values => readLongevityState(values[0])
    }
  },
  create: ({ toolCalls }) => ({
    id: 'subagent-longevity',
    supportsSubagentCoordination: () => true,
    supportsBoundedSubagentExecution: () => true,
    getModels: async () => [{
      id: LONGEVITY_MODEL,
      provider: 'subagent-longevity',
      providerModel: 'controlled',
      displayName: 'Controlled durable longevity',
      type: 'llm',
      supportsTools: true,
      maxContextLength: LONGEVITY_CONTEXT_WINDOW_TOKENS
    }],
    isValidModel: async model => model === LONGEVITY_MODEL,
    getResponse: async () => {
      throw new Error('Use the controlled streaming fixture');
    },
    getResponseEvents: options => stream(toolCalls, options),
  }),
};

async function* stream(coordinator: ApprovalAwareToolCallCoordinator<LongevityState>, options: LLMResponseOptions): AsyncGenerator<LLMExecutionEvent> {
  const context = options.toolExecutionContext;
  const session = context?.executionSession;

  assert(context && session && options.runId, 'Longevity requires an actual durable execution session');
  const directory = process.env.GAIA_SUBAGENT_LONGEVITY_DIRECTORY;

  assert(directory && process.env.GAIA_SUBAGENT_FIXTURE_PROCESS === 'true');
  const latest = [...options.messages].reverse().find(message => message.role === 'user')?.content
    .flatMap(item => item.type === 'text' ? [item.text] : []).join('\n') ?? '';
  const child = !!context.subagentBudget;

  await recordRetainedHistory(options, directory, child, latest);
  let state = initialLongevityState(child, latest);

  if (options.approvalResumeCheckpoint) {
    state = yield* relay(coordinator.resume({
      checkpoint: options.approvalResumeCheckpoint,
      model: options.model,
      selectedTools: options.tools ?? [],
      context,
      abortSignal: options.abortSignal
    }), state, options, directory);
  }

  while (true) {
    options.abortSignal?.throwIfAborted();

    if (state.final) {
      yield {
        event: 'message.completed',
        type: 'message.completed',
        message: {
          role: 'assistant',
          content: [{
            type: 'text',
            text: `${child ? 'Longevity child' : 'Longevity parent'} completed ${LONGEVITY_MARKER}`
          }]
        }
      };

      return;
    }
    // Every request crosses the production continuation/fence/budget path.
    const expected = readLongevityState(state);
    const [prepared] = await session.prepareRequest({ provider: 'external:subagent-longevity', model: options.model, codecVersion: 1 }, [state], {
      contextWindowTokens: LONGEVITY_CONTEXT_WINDOW_TOKENS,
      reservedOutputTokens: 256,
      countTokens: async items => Math.ceil(JSON.stringify(items).length / 4) + 256,
      compact: () => Promise.reject(new Error('Compaction is disabled in the longevity profile')),
    });

    state = assertLongevityPreparedState(expected, prepared);

    if (child && state.phase === 'report') await holdChildReport(options, state, directory, session.authority.ownerId);

    session.toolRoundBudget.consume();
    const call = longevityCall(state, options.runId, child);

    state = yield* relay(coordinator.execute({
      runId: options.runId,
      userId: options.userId,
      model: options.model,
      baseMessageCount: 0,
      selectedTools: options.tools ?? [],
      calls: [call],
      continuation: { ...state, turn: state.turn + 1 },
      context,
      abortSignal: options.abortSignal
    }), state, options, directory);
    await holdParentAfterWait(options, state, directory, child, session.authority.ownerId);
    await context.beforeModelContinuation?.();
  }
}

async function recordRetainedHistory(options: LLMResponseOptions, directory: string, child: boolean, latest: string): Promise<void> {
  if (child && !options.approvalResumeCheckpoint && (latest.includes('Reuse retained') || latest.includes('queued FIFO task'))) {
    assert(options.messages.some(message => message.role === 'assistant' && message.content.some(item => item.type === 'text'
      && item.text.includes(`Longevity child completed ${LONGEVITY_MARKER}`))), 'Reused execution must receive the original canonical result in retained history');
    await writeFile(join(directory, `longevity-retained-history-${options.runId}.json`), JSON.stringify({
      runId: options.runId,
      originalResultPresent: true,
      messageCount: options.messages.length,
    }));
  }
}

function initialLongevityState(child: boolean, latest: string): LongevityState {
  let phase = latest.includes('"reuse":true') ? 'list' : 'spawn';

  if (child) phase = process.env.GAIA_SUBAGENT_LONGEVITY_WORKSPACE === 'true' ? 'workspace-start' : 'report';

  return { turn: 0, phase, workerId: '', workspaceId: '', final: false };
}

async function holdChildReport(options: LLMResponseOptions, state: LongevityState, directory: string, ownerId: string): Promise<void> {
  await writeFile(join(directory, `longevity-owner-${options.runId}.json`), JSON.stringify({
    runId: options.runId,
    workerId: process.env.GAIA_SUBAGENT_FIXTURE_WORKER_ID,
    pid: process.pid,
    turn: state.turn
  }));

  for (const boundary of ['parent-companion', 'api', 'child']) {
    if (!await exists(join(directory, `longevity-${boundary}-crash-arm-${options.runId}`))
      || await exists(join(directory, `longevity-${boundary}-crash-spent-${options.runId}`))) continue;

    await writeFile(join(directory, `longevity-${boundary}-crash-spent-${options.runId}`), 'spent', { flag: 'wx' });
    await writeFile(join(directory, `longevity-${boundary}-crash-claim.json`), JSON.stringify({
      runId: options.runId,
      workerId: process.env.GAIA_SUBAGENT_FIXTURE_WORKER_ID,
      pid: process.pid,
      ownerId,
      turn: state.turn,
      workspaceId: state.workspaceId,
      boundary
    }));
    options.abortSignal?.throwIfAborted();
    await new Promise<void>((_resolve, reject) => {
      options.abortSignal?.addEventListener('abort', () => reject(options.abortSignal?.reason), { once: true });
    });
  }

  if (await exists(join(directory, `longevity-release-${options.runId}`))) {
    state.phase = state.workspaceId ? 'workspace-final-read' : 'final-report';
  } else await delay(Number(process.env.GAIA_SUBAGENT_LONGEVITY_PACING_MS), undefined, { signal: options.abortSignal ?? undefined });
}

async function holdParentAfterWait(options: LLMResponseOptions, state: LongevityState, directory: string,
  child: boolean, ownerId: string): Promise<void> {
  if (child || state.phase !== 'wait' || state.turn < 3 || await exists(join(directory, 'longevity-crash-spent'))) return;

  assert(options.runId, 'Longevity requires an actual Run');

  try {
    await writeFile(join(directory, 'longevity-crash-spent'), options.runId, { flag: 'wx' });
    await writeFile(join(directory, 'longevity-crash-claim.json'), JSON.stringify({
      runId: options.runId,
      workerId: process.env.GAIA_SUBAGENT_FIXTURE_WORKER_ID,
      pid: process.pid,
      ownerId,
      turn: state.turn
    }));
    await new Promise<void>((_resolve, reject) => {
      options.abortSignal?.addEventListener('abort', () => reject(options.abortSignal?.reason), { once: true });
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
}

export function longevityCall(state: LongevityState, runId: string, child: boolean): ProviderToolCall {
  const providerCallId = `${runId}:longevity:${state.turn}`;
  const call = (toolName: string, args: RunApprovalJsonValue): ProviderToolCall => ({ providerCallId, toolName, arguments: args });

  if (state.phase === 'spawn') return call('subagent_spawn', {
    name: 'Durable longevity reviewer',
    task: `Retain ${LONGEVITY_MARKER}. Report progress until explicitly released.`
  });

  if (state.phase === 'list') return call('subagent_list', {});

  if (state.phase === 'message') return call('subagent_message', {
    subagentId: state.workerId,
    task: `Reuse retained ${LONGEVITY_MARKER}; report until explicitly released.`
  });

  if (state.phase === 'wait') return call('subagent_wait', { subagentIds: [state.workerId] });

  if (state.phase === 'update') return call('subagent_update', { message: `Durable child progress observed at parent turn ${state.turn}.` });

  if (state.phase === 'workspace-start') return call('workspace_run_start', {});

  if (state.phase === 'workspace-write') return call('workspace_exec', {
    runId: state.workspaceId,
    command: `mkdir -p artifacts; printf '%s\\n' '${LONGEVITY_MARKER}' >> artifacts/effects.txt; printf '%s' '${LONGEVITY_MARKER}' > artifacts/longevity.txt`
  });

  if (state.phase === 'workspace-read' || state.phase === 'workspace-final-read') return call('workspace_read_file', { runId: state.workspaceId, path: 'artifacts/longevity.txt' });

  if (state.phase === 'workspace-effects-read' || state.phase === 'workspace-final-effects-read') return call('workspace_read_file', { runId: state.workspaceId, path: 'artifacts/effects.txt' });

  assert(child && ['report', 'final-report'].includes(state.phase), 'Unknown controlled phase');

  return call('subagent_report', { message: `${state.phase === 'final-report' ? 'Final' : 'Paced'} durable milestone ${state.turn}: ${LONGEVITY_MARKER}` });
}

async function* relay(events: AsyncIterable<ApprovalToolCallEvent<LongevityState>>, state: LongevityState,
  options: LLMResponseOptions, directory: string): AsyncGenerator<LLMExecutionEvent, LongevityState> {
  for await (const event of events) {
    if (event.kind === 'completed') {
      state = readLongevityState(event.continuation);

      for (const outcome of event.outcomes) {
        assert.equal(outcome.status, 'completed', 'A controlled tool must settle successfully');
        const output = outcome.output as Record<string, unknown>;

        if (state.phase === 'spawn') {
          assert.equal(typeof output.id, 'string');
          state.workerId = String(output.id);
          state.phase = 'wait';
        }
        else if (state.phase === 'list') {
          const workers = output.subagents as Array<{ id: string; state: string }>;

          assert.equal(workers.filter(worker => worker.state === 'open').length, 1);
          state.workerId = workers.find(worker => worker.state === 'open')!.id;
          state.phase = 'message';
        }
        else if (state.phase === 'message' || state.phase === 'update') state.phase = 'wait';
        else if (state.phase === 'wait') {
          state.final = longevityWaitCompleted(output);
          state.phase = 'update';
        }
        else if (state.phase === 'workspace-start') {
          assert.equal(typeof output.runId, 'string');
          state.workspaceId = String(output.runId);
          state.phase = 'workspace-write';
        }
        else if (state.phase === 'workspace-write') state.phase = 'workspace-read';
        else if (state.phase === 'workspace-read' || state.phase === 'workspace-final-read') {
          const bytes = exactArtifactText(outcome.output);

          assert.equal(bytes, LONGEVITY_MARKER);
          await writeFile(join(directory, `longevity-artifact-${options.runId}-${state.turn}.json`), JSON.stringify({
            runId: options.runId,
            workspaceId: state.workspaceId,
            turn: state.turn,
            final: state.phase === 'workspace-final-read',
            sha256: createHash('sha256').update(bytes).digest('hex'),
            at: new Date().toISOString()
          }));
          state.phase = state.phase === 'workspace-final-read' ? 'workspace-final-effects-read' : 'workspace-effects-read';
        } else if (state.phase === 'workspace-effects-read' || state.phase === 'workspace-final-effects-read') {
          assert.equal(exactArtifactText(outcome.output), `${LONGEVITY_MARKER}\n`, 'The shell effect must occur exactly once across recovery');
          state.phase = state.phase === 'workspace-final-effects-read' ? 'final-report' : 'report';
        } else if (state.phase === 'final-report') state.final = true;
        else if (state.phase === 'report' && state.workspaceId) state.phase = 'workspace-read';

        await appendFile(join(directory, `longevity-operations-${options.runId}.jsonl`), JSON.stringify({
          providerCallId: outcome.providerCallId,
          turn: state.turn,
          phase: state.phase,
          workerId: state.workerId,
          workspaceId: state.workspaceId,
          at: new Date().toISOString(),
        }) + '\n');
        await writeFile(join(directory, `longevity-ack-${options.runId}.json`), JSON.stringify({
          runId: options.runId,
          workerId: process.env.GAIA_SUBAGENT_FIXTURE_WORKER_ID,
          pid: process.pid,
          turn: state.turn,
          phase: state.phase,
          at: new Date().toISOString()
        }));
      }
    } else if (event.kind === 'tool_invocation') yield {
      event: 'message.tool_invocation.updated',
      type: 'message.tool_invocation.updated',
      toolInvocation: event.toolInvocation
    };
    else yield event.event;
  }

  return state;
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);

    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;

    throw error;
  }
}
