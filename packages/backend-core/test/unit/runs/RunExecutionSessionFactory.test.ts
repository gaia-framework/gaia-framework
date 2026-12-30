import { executeProviderChat } from '../../../src/core/infrastructure/ai/llm/execution/ProviderChatExecution.js';
import { createOpenAICompatibleMessageCodec } from '../../../src/core/infrastructure/models/chat/completions/OpenAICompatibleChatCompletionProtocol.js';
import type { ChatCompletionService } from '../../../src/core/infrastructure/services/chat/ChatCompletionService.js';
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions.js';
import { resolveRunExecutionSettings } from '../../../src/core/application/services/runs/ResolveRunExecutionSettings.js';
import { RunContextManagementError } from '../../../src/core/domain/errors/RunContextManagementError.js';
import { RunContextContentUnsupportedError } from '../../../src/core/domain/errors/RunContextContentUnsupportedError.js';
import assert from 'node:assert/strict';
import sinon from 'sinon';
import type { ContentMediaContext } from '../../../src/core/domain/ports/services/media/ContentMediaService.js';
import { RunExecutionSessionFactoryImpl } from '../../../src/core/application/services/runs/RunExecutionSessionFactoryImpl.js';
import { AesGcmRunApprovalContinuationProtector } from '../../../src/core/infrastructure/services/runs/approval/AesGcmRunApprovalContinuationProtector.js';
import type { RunContinuationState } from '../../../src/core/domain/models/runs/RunContinuationState.js';
import type { RunApprovalCheckpoint, RunApprovalJsonValue } from '../../../src/core/domain/models/runs/RunApproval.js';
import { RunRecoveryRequiredError } from '../../../src/core/domain/errors/RunRecoveryRequiredError.js';
import type { RunExecutionInputBoundary } from '../../../src/core/domain/services/runs/RunExecutionSession.js';
import { subagentJoinInputBoundary } from '../../../src/core/domain/services/runs/SubagentJoinContinuation.js';
import { responsesToolResultProjector } from '../../../src/core/infrastructure/ai/llm/context/codecs/RunToolResultCodecs.js';
import { createRunMediaContextCodec } from '../../../src/core/infrastructure/ai/llm/context/codecs/RunMediaContextCodecs.js';
import { boundRunToolResult } from '../../../src/core/domain/services/runs/RunToolResultContext.js';
import type { ResponseInputItem } from 'openai/resources/responses/responses.js';

const binding = { provider: 'openai_responses' as const, model: 'fixture', codecVersion: 1 };
const input = {
  authority: { runId: 'run-1', ownerId: 'owner-1' },
  userId: 'user-1',
  settings: { durable: true, maxToolCallRounds: null, context: { mode: 'auto' as const } },
  signal: new AbortController().signal,
};

function fixture(mediaArchive?: ConstructorParameters<typeof RunExecutionSessionFactoryImpl>[5]) {
  let state: RunContinuationState | null = null;
  let encryptionKey = 'ab'.repeat(32);
  let checkpoint: RunApprovalCheckpoint | null = null;
  const storeStructuredMedia = sinon.spy(async (value: unknown, _context: ContentMediaContext) => value);
  const factory = new RunExecutionSessionFactoryImpl({
    get: async () => state && structuredClone(state),
    save: async value => {
      state = structuredClone({ ...value, revision: value.revision + 1 });

      return state;
    },
  }, { getActiveCheckpointForRun: async () => checkpoint } as never,
    new AesGcmRunApprovalContinuationProtector({ getOptionalString: () => encryptionKey } as never), {
      storeStructuredMedia,
      resolveStructuredMedia: async (value: unknown) => value,
    } as never, undefined, mediaArchive);
  const adapter = {
    contextWindowTokens: 100,
    reservedOutputTokens: 10,
    countTokens: async (items: readonly string[]) => items.length * 10,
    compact: async () => ['summary of completed work', 'recent exchange'],
  };

  return {
    factory,
    adapter,
    storeStructuredMedia,
    changeKey: (value: string) => {
      encryptionKey = value;
    },
    state: () => state!,
    checkpoint: (value: RunApprovalCheckpoint | null) => {
      checkpoint = value;
    }
  };
}

describe('Durable working context', () => {
  it('reports the post-compaction input once, separate from cumulative usage, or clears it', async () => {
    const f = fixture();
    const reports: unknown[] = [];
    const session = await f.factory.create({
      ...input,
      settings: resolveRunExecutionSettings(undefined),
      onContextUsage: async (snapshot) => { reports.push(snapshot); },
    });
    const reduced = await session.prepareRequest(binding, Array(8).fill('message'), {
      ...f.adapter, countAccuracy: 'measured',
    });
    const expected = { inputTokens: 20, windowTokens: 100, reservedOutputTokens: 10, usableTokens: 90 };
    assert.deepEqual(reports, [{ ...expected, accuracy: 'measured' }]);
    await session.prepareRequest(binding, reduced, f.adapter);
    assert.deepEqual(reports.at(-1), { ...expected, accuracy: 'estimated' });
    await session.prepareRequest(binding, reduced);
    assert.equal(reports.at(-1), null);
  });

  it('signals automatic compaction only across a real reduction and confirmed context save', async () => {
    const f = fixture();
    const events: string[] = [];
    const session = await f.factory.create({
      ...input,
      settings: resolveRunExecutionSettings(undefined),
      onCompaction: async (state) => {
        events.push(state);
        if (state === 'compacted') events.push('saved:' + f.state().compactions);
      },
    });
    const history = Array.from({ length: 8 }, (_, i) => 'message-' + i);
    const compact = async () => {
      events.push('provider');
      return f.adapter.compact();
    };
    const reduced = await session.prepareRequest(binding, history, { ...f.adapter, compact });
    assert.deepEqual(events, ['compacting', 'provider', 'compacted', 'saved:1']);
    events.length = 0;
    await session.prepareRequest(binding, reduced, f.adapter);
    assert.deepEqual(events, []);
  });

  it('keeps the saved context when a progress subscriber is unavailable', async () => {
    const f = fixture();
    const session = await f.factory.create({
      ...input,
      settings: resolveRunExecutionSettings(undefined),
      onCompaction: async () => { throw new Error('offline'); },
    });
    const history = Array.from({ length: 8 }, (_, i) => 'message-' + i);
    assert.deepEqual(await session.prepareRequest(binding, history, f.adapter), await f.adapter.compact());
    assert.equal(f.state().compactions, 1);
  });

  const reservations: Record<string, number> = { 'output fills window': 100, 'one input token': 99 };
  for (const capability of ['no adapter', 'no window', 'output fills window', 'one input token', 'uncountable media']) {
    it('keeps estimated input through restart for automatic Runs with ' + capability, async () => {
      const f = fixture();
      const settings = resolveRunExecutionSettings(undefined, { context: { mode: 'auto' } });
      const messages = Array.from({ length: 12 }, (_, i) => 'message-' + i);
      const adapter = capability === 'no adapter' ? undefined : {
        ...f.adapter,
        contextWindowTokens: capability === 'no window' ? undefined : 100,
        reservedOutputTokens: reservations[capability] ?? 10,
        countTokens: async () => {
          if (capability === 'uncountable media') throw new RunContextContentUnsupportedError();
          return 12;
        },
      };
      const first = await f.factory.create({ ...input, settings });
      assert.deepEqual(await first.prepareRequest(binding, messages, adapter), messages);
      assert.equal(f.state().contextCountingSkips, 1);
      assert.equal(f.state().compactions, 0);

      const resumed = await f.factory.create({ ...input, settings: structuredClone(settings) });
      assert.deepEqual(await resumed.prepareRequest(binding, ['replacement'], adapter), messages);
      assert.equal(f.state().contextCountingSkips, 2);

      // Existing snapshots predate the local input guard and can contain unbudgeted history.
      const previous = await fixture().factory.create(input);
      await assert.rejects(previous.prepareRequest(binding, messages, adapter), RunContextManagementError);
    });
  }

  it('compacts countable input under the inherited default and propagates counter failures', async () => {
    const f = fixture();
    const settings = resolveRunExecutionSettings(undefined);
    const session = await f.factory.create({ ...input, settings });
    const history = Array.from({ length: 8 }, (_, i) => 'message-' + i);
    assert.deepEqual(await session.prepareRequest(binding, history, f.adapter), await f.adapter.compact());
    assert.equal(f.state().compactions, 1);
    assert.equal(f.state().contextCountingSkips, 0);
    const broken = { ...f.adapter, countTokens: async () => { throw new Error('Service unavailable'); } };
    await assert.rejects(session.prepareRequest(binding, history, broken), RunContextManagementError);
    assert.equal(f.state().contextCountingSkips, 0);
  });

  it('restores canonical application messages and preserves the native checkpoint after a worker restart', async () => {
    const f = fixture();
    const route = { provider: 'external:weather' as const, model: 'weather/today', codecVersion: 1 };
    const nativeRoute = { ...route, provider: 'external:weather:upstream' as const, model: 'native-today' };
    const first = await f.factory.create(input);
    await first.prepareExternalTurn(route, ['original'], false);
    const replacement = await f.factory.create(input);
    assert.deepEqual(await replacement.prepareExternalTurn(route, ['changed'], false), ['original']);
    await replacement.assertBinding(nativeRoute);
    assert.deepEqual(await replacement.prepareRequest(nativeRoute, ['native state'], f.adapter), ['native state']);
    const next = await f.factory.create(input);
    assert.deepEqual(await next.prepareExternalTurn(route, ['rebuilt'], false), ['rebuilt']);
    assert.deepEqual(await next.prepareRequest(nativeRoute, ['wrong'], f.adapter), ['native state']);
    await assert.rejects(next.prepareExternalTurn({ ...route, codecVersion: 2 }, [], true), RunRecoveryRequiredError);
  });

  it('opens an older native checkpoint before recording its public model route', async () => {
    const f = fixture();
    const route = { provider: 'external:weather' as const, model: 'weather/today', codecVersion: 1 };
    const upstream = { ...route, model: 'upstream-weather-v3' };
    const original = await f.factory.create(input);
    await original.prepareRequest(upstream, ['old native input'], f.adapter);
    const replacement = await f.factory.create(input);
    await replacement.prepareExternalTurn(route, ['rebuilt'], false);
    assert.deepEqual(await replacement.prepareRequest(upstream, ['updated'], f.adapter), ['old native input']);
    assert.deepEqual(f.state().externalProviderBinding, route);
  });

  it('persists one changed-input recovery per model round across a worker restart', async () => {
    const f = fixture();
    const session = await f.factory.create(input);
    await session.prepareRequest(binding, ['first', 'second', 'third', 'fourth'], f.adapter);
    const reduced = await session.recoverRejectedContext();
    assert.deepEqual(reduced, ['summary of completed work', 'recent exchange']);
    assert.equal(f.state().compactions, 1);
    await assert.rejects(session.recoverRejectedContext(), RunContextManagementError);
    const resumed = await f.factory.create(input);
    assert.deepEqual(await resumed.prepareRequest(binding, [], f.adapter), reduced);
    await assert.rejects(resumed.recoverRejectedContext(), RunContextManagementError);
  });
  it('persists compatibility skips and media across recovery without claiming a compaction', async () => {
    const f = fixture();
    const compatible = { ...input, settings: { ...input.settings, context: { mode: 'auto' as const, unsupportedContent: 'preserve' as const } } };
    const media = [{ type: 'input_image', image_url: 'https://example.test/image.png' }];
    const unsupported = { ...f.adapter, compact: async () => media, countTokens: async () => { throw new RunContextContentUnsupportedError(); } };
    const session = await f.factory.create(compatible);
    const prepared = await session.prepareRequest(binding, media, unsupported);

    assert.deepEqual(prepared, media);
    sinon.assert.calledWithMatch(f.storeStructuredMedia, media, {
      userId: input.userId, runId: input.authority.runId, scope: 'execution/working-context', listed: false,
    });
    assert.equal(f.state().contextCountingSkips, 1);
    assert.equal(f.state().compactions, 0);
    const restored = await f.factory.create(compatible);

    assert.deepEqual(await restored.prepareRequest(binding, [], unsupported), media);
    assert.equal(f.state().contextCountingSkips, 2);
    assert.equal(f.state().compactions, 0);
  });
  for (const changeMedia of [false, true]) {
    it(`counts an unchanged tool result once and recounts media changes (changed=${changeMedia})`, async () => {
      const f = fixture({} as never);
      const session = await f.factory.create(input);
      const reference = { runId: 'run-1', checkpointId: 'checkpoint', providerCallId: 'call' };
      session.retainToolResults([{ reference, toolName: 'calculate', value: 391 }]);
      const items: ResponseInputItem[] = [{ type: 'function_call_output', call_id: 'call', output: '391' }];
      const counted: ResponseInputItem[][] = [];
      const codec = createRunMediaContextCodec<ResponseInputItem>('responses');
      const media: ResponseInputItem = { role: 'user', content: [{ type: 'input_image', image_url: 'https://example.org/a.png', detail: 'low' }] };
      const adapter = {
        contextWindowTokens: 1000, reservedOutputTokens: 10,
        toolResults: responsesToolResultProjector,
        mediaContext: {
          retirementAllowed: true,
          partition: (history: readonly ResponseInputItem[]) => ({ pinned: [], history: [...history], recent: [] }),
          codec: { ...codec, replace: (history: readonly ResponseInputItem[]) => changeMedia ? [...history, media] : [...history] },
        },
        countTokens: async (request: readonly ResponseInputItem[]) => {
          counted.push([...request]);
          return 20;
        },
        compact: async (request: readonly ResponseInputItem[]) => [...request],
      };

      const prepared = await session.prepareRequest(binding, items, adapter);
      assert.equal(counted.length, changeMedia ? 2 : 1);
      assert.deepEqual(counted.at(-1), prepared);
    });
  }

  it('persists the jointly budgeted result window and restores it without executing tools', async () => {
    const f = fixture();
    const results = Array.from({ length: 8 }, (_, index) => ({
      reference: { runId: 'run-1', checkpointId: 'checkpoint', providerCallId: `call-${index}` },
      toolName: 'subagent_wait', value: `worker-${index} `.repeat(5000),
    }));
    const nativeInput: ResponseInputItem[] = results.flatMap(result => [
      { type: 'function_call', call_id: result.reference.providerCallId, name: 'subagent_wait', arguments: '{}' },
      { type: 'function_call_output', call_id: result.reference.providerCallId, output: JSON.stringify(boundRunToolResult(result.value, result.reference)) },
    ]);
    const contextAdapter = {
      contextWindowTokens: 150_000, reservedOutputTokens: 8000,
      toolResults: responsesToolResultProjector,
      countTokens: async (items: readonly ResponseInputItem[]) => JSON.stringify(items).length,
      compact: async (items: readonly ResponseInputItem[]) => [...items],
    };
    const session = await f.factory.create(input);
    session.retainToolResults(results);
    const prepared = await session.prepareRequest(binding, nativeInput, contextAdapter);

    assert.ok(await contextAdapter.countTokens(prepared) < (150_000 - 8000) * 0.75);
    const outputs = prepared.filter(item => item.type === 'function_call_output');
    assert.equal(outputs.length, 8);
    assert.ok(outputs.some(item => typeof item.output === 'string' && item.output.length > 32_768));

    const restoredSession = await f.factory.create(input);
    const restored = await restoredSession.prepareRequest(binding, [], contextAdapter);
    assert.deepEqual(restored, prepared);
    assert.equal(results[0].value.length, 45_000);
  });

  it('rejects cross-run result registration and conflicting checkpoint identities', async () => {
    const f = fixture();
    const session = await f.factory.create(input);
    const result = { reference: { runId: 'foreign', checkpointId: 'checkpoint', providerCallId: 'call' }, toolName: 'read', value: 'result' };

    assert.throws(() => session.retainToolResults([result]), RunRecoveryRequiredError);
    session.retainToolResults([{ ...result, reference: { ...result.reference, runId: 'run-1' } }]);
    assert.throws(() => session.retainToolResults([{ ...result, reference: { ...result.reference, runId: 'run-1', checkpointId: 'other' } }]), RunRecoveryRequiredError);
  });

  it('dispatches the refreshed native chat instruction for a repeated tool join with the same checkpoint ID', async () => {
    const f = fixture();
    const checkpoint: RunApprovalCheckpoint = {
      id: 'same-tool-checkpoint',
      runId: input.authority.runId,
      approvalRequestId: null,
      kind: 'subagent_join',
      durableExecution: true,
      provider: 'chat_completions',
      status: 'executing',
      baseSnapshotRunId: input.authority.runId,
      baseMessageCount: 0,
      continuationDelta: [],
      toolCalls: [],
      createdAt: new Date(0),
      updatedAt: new Date(0)
    };

    f.checkpoint(checkpoint);
    const chatBinding = { provider: 'chat_completions' as const, model: 'fixture', codecVersion: 1 };
    const prior: ChatCompletionMessageParam[] = [
      { role: 'system', content: 'Task instructions. First child result: first-42' },
      { role: 'user', content: 'Task' },
      { role: 'assistant', content: 'First proposed completion' },
    ];
    const firstSession = await f.factory.create(input);

    firstSession.setInputBoundary({ checkpointId: checkpoint.id, fingerprint: '11'.repeat(32) });
    await firstSession.prepareRequest(chatBinding, prior, {
      contextWindowTokens: 8192,
      reservedOutputTokens: 256,
      countTokens: async () => 1,
      compact: async items => [...items]
    });
    let dispatched: readonly ChatCompletionMessageParam[] = [];
    const completion = {
      id: 'result',
      object: 'chat.completion' as const,
      created: 0,
      model: 'fixture',
      choices: [{
        index: 0,
        finish_reason: 'stop' as const,
        logprobs: null,
        message: { role: 'assistant' as const, content: 'Both results retained' }
      }]
    };
    const service = {
      resumeToolCompletionResponse: async () => ({ kind: 'continued', messages: prior, continuationTurns: [] }),
      getToolDefinitions: () => [],
      getChatCompletion: async (_request: unknown, messages: readonly ChatCompletionMessageParam[], _model: unknown, _tools: unknown, settings: { maxTokens: number }) => {
        assert.equal(settings.maxTokens, 256, 'The transport must retain the captured output allowance');
        dispatched = messages;

        return completion;
      },
    } as unknown as ChatCompletionService;

    for (const crashedAfterPrepare of [false, true]) {
      const session = await f.factory.create(input);

      session.setInputBoundary({ checkpointId: checkpoint.id, fingerprint: '22'.repeat(32) });
      await executeProviderChat({
        modelInfo: {
          id: 'fixture',
          type: 'llm',
          provider: 'fixture',
          providerModel: 'fixture',
          displayName: 'Fixture',
          maxContextLength: 8192,
          maxOutputTokens: 256
        },
        messages: [{
          role: 'system',
          content: 'Task instructions. First child result: first-42. Second child result: second-73'
        }],
        options: {
          model: 'fixture',
          userId: input.userId,
          runId: input.authority.runId,
          messages: [],
          settings: { maxTokens: 256 },
          approvalResumeCheckpoint: checkpoint,
          toolExecutionContext: {
            userId: input.userId,
            subagentCoordination: true,
            execution: input.settings,
            executionSession: session
          }
        },
        codec: createOpenAICompatibleMessageCodec<ChatCompletionMessageParam>(),
        service,
        request: async () => completion,
        toMessage: message => ({ role: 'assistant', content: [{ type: 'text', text: message.content ?? '' }] }),
      });
      assert(JSON.stringify(dispatched).includes('second-73'),
        `The actual chat transport must receive the newly joined child result ${crashedAfterPrepare ? 'after a crash at the same boundary' : 'at a changed boundary'}`);
    }
  });

  for (const crashBeforeSession of [false, true])
    it(`keeps canonical completion-join input after consumption ${crashBeforeSession ? 'and a crash before session creation' : 'before the first provider request'}`, async () => {
      const f = fixture();

      await (await f.factory.create(input)).prepareRequest(binding, ['Original task input'], f.adapter);
      f.checkpoint({ id: 'completion-join', kind: 'subagent_join' } as RunApprovalCheckpoint);

      if (crashBeforeSession) f.checkpoint(null);

      const session = await f.factory.create(input);

      f.checkpoint(null);
      const boundary = { checkpointId: 'completion-join', fingerprint: '11'.repeat(32) };

      session.setInputBoundary(boundary);
      const canonical = ['Original task input', 'Prior completed child result: first-42', 'New child result: second-73'];

      assert.deepEqual(await session.prepareRequest(binding, canonical, f.adapter), canonical);
      assert.deepEqual(f.state().inputBoundary, boundary);
      assert(!JSON.stringify(f.state()).includes('first-42'));
    });

  it('restores a prepared completion join after a crash but advances a later join with the same checkpoint ID', async () => {
    const f = fixture();

    await (await f.factory.create(input)).prepareRequest(binding, ['Original task input'], f.adapter);
    const createJoined = async (boundary: RunExecutionInputBoundary) => {
      const session = await f.factory.create(input);

      session.setInputBoundary(boundary);

      return session;
    };
    const firstBoundary = { checkpointId: 'completion-join', fingerprint: '11'.repeat(32) };
    const canonical = ['Original task input', 'Canonical child result: first-42'];

    assert.deepEqual(await (await createJoined(firstBoundary)).prepareRequest(binding, canonical, f.adapter), canonical);

    assert.deepEqual(await (await createJoined(firstBoundary)).prepareRequest(binding, [], f.adapter), canonical);
    const next = [...canonical, 'Canonical second child result: second-73'];
    const secondBoundary = { checkpointId: 'completion-join', fingerprint: '22'.repeat(32) };

    assert.deepEqual(await (await createJoined(secondBoundary)).prepareRequest(binding, next, f.adapter), next);
    assert.deepEqual(f.state().inputBoundary, secondBoundary);
    assert(!JSON.stringify(f.state()).includes('second-73'));
  });

  it('restores compacted canonical input at the same boundary and clears that boundary for a later tool turn', async () => {
    const f = fixture();
    const boundary = { checkpointId: 'completion-join', fingerprint: '11'.repeat(32) };
    const original = Array.from({ length: 8 }, (_, index) => `canonical result ${index}`);
    const first = await f.factory.create(input);

    first.setInputBoundary(boundary);
    const compacted = await first.prepareRequest(binding, original, f.adapter);

    assert.equal(f.state().compactions, 1);
    const restored = await f.factory.create(input);

    restored.setInputBoundary(boundary);
    assert.deepEqual(await restored.prepareRequest(binding, [], f.adapter), compacted);
    assert.equal(f.state().compactions, 1);
    await assert.rejects((await f.factory.create(input)).prepareRequest(binding, [], f.adapter), RunRecoveryRequiredError);

    f.checkpoint({ id: 'later-tool', consumedRounds: 3 } as RunApprovalCheckpoint);
    restored.toolRoundBudget.consume();
    const next = [...compacted, 'exact subsequent tool output'];

    assert.deepEqual(await restored.prepareRequest(binding, next, f.adapter), next);
    assert.equal(f.state().inputBoundary, undefined);
    assert.equal(f.state().checkpointId, 'later-tool');
    assert.equal(f.state().compactions, 1);
    assert.deepEqual(await (await f.factory.create(input)).prepareRequest(binding, [], f.adapter), next);
  });

  it('restores the same protected compacted input when PostgreSQL reorders nested observation object keys', async () => {
    const f = fixture();
    const original: RunApprovalJsonValue[] = [{
      kind: 'subagent_join_observation',
      continuation: [{
        kind: 'subagent_completion',
        content: [{ type: 'image', mediaId: 'owned-media' }, { type: 'text', text: 'Prior child result' }]
      }],
      observation: 'New child result',
      childRunIds: ['child-1', 'child-2']
    }];
    const reordered: RunApprovalJsonValue[] = [{
      childRunIds: ['child-1', 'child-2'],
      observation: 'New child result',
      continuation: [{
        content: [{ mediaId: 'owned-media', type: 'image' }, { text: 'Prior child result', type: 'text' }],
        kind: 'subagent_completion'
      }],
      kind: 'subagent_join_observation'
    }];

    assert.notEqual(JSON.stringify(original), JSON.stringify(reordered));
    const boundary = subagentJoinInputBoundary('completion-join', original);

    assert.deepEqual(subagentJoinInputBoundary('completion-join', reordered), boundary);
    const session = await f.factory.create(input);

    session.setInputBoundary(boundary);
    const compacted = await session.prepareRequest(binding, Array(8).fill('canonical input'), f.adapter);
    const restored = await f.factory.create(input);

    restored.setInputBoundary(subagentJoinInputBoundary('completion-join', reordered));
    assert.deepEqual(await restored.prepareRequest(binding, [], f.adapter), compacted);
    assert.equal(f.state().compactions, 1);
    const changed = structuredClone(original);
    const entry = changed[0];

    assert(entry && typeof entry === 'object' && !Array.isArray(entry));
    entry.childRunIds = ['child-2', 'child-1'];
    assert.notDeepEqual(subagentJoinInputBoundary('completion-join', changed), boundary);
  });

  it('persists more than 100 rounds with the ordinary task policy and retains consumption after restart', async () => {
    const f = fixture();
    const settings = resolveRunExecutionSettings(undefined);
    const session = await f.factory.create({ ...input, settings });

    for (let index = 0; index < 500; index += 1) {
      session.toolRoundBudget.consume();
      await session.prepareRequest(binding, ['retained context'], f.adapter);
    }

    assert.equal(f.state().rounds, 500);
    const resumed = await f.factory.create({ ...input, settings });

    assert.equal(resumed.toolRoundBudget.consumed, 500);
    resumed.toolRoundBudget.consume();
    await resumed.prepareRequest(binding, [], f.adapter);
    assert.equal(f.state().rounds, 501);
    assert.deepEqual(resumed.getPreparedInput(), ['retained context']);
  });

  it('preserves an explicit finite task limit after restart', async () => {
    const f = fixture();
    const settings = resolveRunExecutionSettings({ maxToolCallRounds: 1 });
    const session = await f.factory.create({ ...input, settings });

    session.toolRoundBudget.consume();
    await session.prepareRequest(binding, ['recorded first round'], f.adapter);
    const resumed = await f.factory.create({ ...input, settings });

    assert.throws(() => resumed.toolRoundBudget.consume());
    assert.equal(f.state().rounds, 1);
  });

  it('refuses an unknown future settings version before creating or restoring a continuation', async () => {
    const f = fixture();

    await assert.rejects(f.factory.create({
      ...input,
      settings: { ...input.settings, version: 2 } as unknown as typeof input.settings,
    }), RunRecoveryRequiredError);
    assert.equal(f.state(), null);
  });

  it('authenticates transport-bound context and blocks retargeting before approval replay', async () => {
    const f = fixture();
    const transportBinding = { ...binding, model: 'azure/team-sol', codecVersion: 2, transportIdentity: 'ab'.repeat(32) };
    const first = await f.factory.create(input);

    await first.assertBinding(transportBinding);
    await first.prepareRequest(transportBinding, ['opaque provider state'], f.adapter);
    const previous = structuredClone(f.state());

    assert.equal((previous.workingContext?.[0] as Record<string, unknown>).version, 3);
    const resumed = await f.factory.create(input);

    await resumed.assertBinding(transportBinding);
    assert.deepEqual(await resumed.prepareRequest(transportBinding, [], f.adapter), ['opaque provider state']);
    const restoredState = structuredClone(f.state());

    for (const changed of [
      { ...transportBinding, transportIdentity: 'cd'.repeat(32) },
      { ...transportBinding, model: 'openai/gpt-6.1-sol' },
      { ...transportBinding, transportIdentity: undefined },
    ]) {
      await assert.rejects(resumed.assertBinding(changed), RunRecoveryRequiredError);
      await assert.rejects(resumed.prepareRequest(changed, [], f.adapter), RunRecoveryRequiredError);
    }

    assert.deepEqual(f.state(), restoredState);
  });

  it('does not retag legacy durable context with a new Responses transport identity', async () => {
    const f = fixture();

    await (await f.factory.create(input)).prepareRequest(binding, ['legacy opaque state'], f.adapter);
    const previous = structuredClone(f.state());

    await assert.rejects((await f.factory.create(input)).assertBinding({
      ...binding, codecVersion: 2, transportIdentity: 'ab'.repeat(32),
    }), RunRecoveryRequiredError);
    assert.deepEqual(f.state(), previous);
  });

  it('compacts only the provider input, encrypts it, and restores it after worker replacement', async () => {
    const f = fixture();
    const original = Array.from({ length: 8 }, (_, i) => `history-${i}`);
    const session = await f.factory.create(input);
    const compacted = await session.prepareRequest(binding, original, f.adapter);

    assert.equal(original.length, 8);
    assert.equal(f.state().compactions, 1);
    assert(!JSON.stringify(f.state()).includes('summary of completed work'));
    const restored = await f.factory.create(input);

    assert.deepEqual(await restored.prepareRequest(binding, original, f.adapter), compacted);
    assert.equal(f.state().compactions, 1);
  });

  it('can retry a failed initial compaction from its original encrypted input', async () => {
    const f = fixture();
    const original = Array(8).fill('original history');
    const session = await f.factory.create(input);

    await assert.rejects(session.prepareRequest(binding, original, {
      ...f.adapter,
      compact: async () => {
        throw new Error('temporary provider failure');
      },
    }), RunContextManagementError);
    assert.equal(f.state().compactions, 0);
    assert.deepEqual(f.state().binding, binding);
    assert(!JSON.stringify(f.state()).includes('original history'));

    const restored = await f.factory.create(input);

    assert.deepEqual(await restored.prepareRequest(binding, [], f.adapter),
      ['summary of completed work', 'recent exchange']);
    assert.equal(f.state().compactions, 1);
  });

  it('lets cancellation interrupt fast local rounds before saving the next request', async () => {
    const f = fixture();
    const cancellation = new AbortController();
    const session = await f.factory.create({ ...input, signal: cancellation.signal });

    setImmediate(() => cancellation.abort());

    await assert.rejects(session.prepareRequest(binding, ['next request'], f.adapter), { name: 'AbortError' });
    assert.equal(f.state(), null);
  });

  it('retains the original checkpoint when its encryption key is unavailable', async () => {
    const f = fixture();

    await (await f.factory.create(input)).prepareRequest(binding, ['saved context'], f.adapter);
    const saved = structuredClone(f.state());

    f.changeKey('cd'.repeat(32));

    await assert.rejects((await f.factory.create(input)).prepareRequest(binding, ['original request'], f.adapter),
      error => error instanceof RunContextManagementError && error.reason === 'continuation_unavailable');
    assert.deepEqual(f.state(), saved);
    f.changeKey('ab'.repeat(32));
    assert.deepEqual(await (await f.factory.create(input)).prepareRequest(binding, [], f.adapter), ['saved context']);
  });

  it('uses the newly completed checkpoint instead of resurrecting the preceding context', async () => {
    const f = fixture();

    await (await f.factory.create(input)).prepareRequest(binding, ['before action'], f.adapter);
    f.checkpoint({ id: 'new-batch', consumedRounds: 7 } as RunApprovalCheckpoint);
    const resumed = await f.factory.create(input);
    const recovered = ['before action', 'exact action', 'recorded result'];

    assert.equal(resumed.toolRoundBudget.consumed, 7);
    assert.deepEqual(await resumed.prepareRequest(binding, recovered, f.adapter), recovered);
    assert.equal(f.state().rounds, 7);
  });

  it('keeps the last valid checkpoint when compaction fails or changes provider binding', async () => {
    const f = fixture();
    const session = await f.factory.create(input);

    await session.prepareRequest(binding, ['valid input'], f.adapter);
    const previous = structuredClone(f.state());

    await assert.rejects(session.prepareRequest(binding, Array(8).fill('large'), {
      ...f.adapter, compact: async () => {
        throw new Error('provider unavailable');
      },
    }));
    assert.deepEqual(f.state(), previous);
    await assert.rejects(session.prepareRequest({ ...binding, model: 'different' }, [], f.adapter), RunRecoveryRequiredError);
  });
});
