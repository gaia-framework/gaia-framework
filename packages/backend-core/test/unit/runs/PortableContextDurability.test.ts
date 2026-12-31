import assert from 'node:assert/strict';
import type Anthropic from '@anthropic-ai/sdk';
import { RunExecutionSessionFactoryImpl } from '../../../src/core/application/services/runs/RunExecutionSessionFactoryImpl.js';
import { RunContextManagementError } from '../../../src/core/domain/errors/RunContextManagementError.js';
import type { RunContinuationState } from '../../../src/core/domain/models/runs/RunContinuationState.js';
import type { RunContinuationRepository } from '../../../src/core/domain/ports/repositories/runs/RunContinuationRepository.js';
import { PortableContextAdapter } from '../../../src/core/infrastructure/ai/llm/context/PortableContextAdapter.js';
import { anthropicContextCodec } from '../../../src/core/infrastructure/ai/llm/context/codecs/PortableContextCodecs.js';
import { ensureAnthropicTerminalResponse } from '../../../src/core/infrastructure/ai/llm/providers/anthropic/AnthropicResponsePolicy.js';
import { AesGcmRunApprovalContinuationProtector } from '../../../src/core/infrastructure/services/runs/approval/AesGcmRunApprovalContinuationProtector.js';

type NativeMessage = Anthropic.Messages.MessageParam;
const binding = { provider: 'anthropic_messages' as const, model: 'durable-summary-fixture', codecVersion: 1 };
const authority = { runId: 'portable-durability-run', ownerId: 'worker-1' };
const largeSummary = JSON.stringify({
  objective: 'Continue task task-alpha in project GAIA Framework',
  constraints: ['Do not publish; approval has not been granted'],
  decisions: ['Use /workspace/gaia/corrected-file.ts; /workspace/gaia/old-file.ts is obsolete'],
  completedWork: ['read_file call-completed returned evidence://task-alpha/result-1'],
  remainingWork: ['Inspect the retained result and finish task-alpha without repeating read_file'],
  resources: Array.from({ length: 240 }, (_, index) => `evidence://task-alpha/exact-result-${index}: /workspace/gaia/resources/resource-${index}.ts`),
});

function nativeHistory(): NativeMessage[] {
  return [
    ...Array.from({ length: 10 }, (_, index): NativeMessage => ({
      role: index % 2 === 0 ? 'user' : 'assistant',
      content: `Historical task evidence ${index}: ${'diagnostic detail '.repeat(800)}`,
    })),
    { role: 'user', content: 'Continue task-alpha using the completed read_file result.' },
    { role: 'assistant', content: [
      { type: 'thinking', thinking: 'Read the corrected path before continuing.', signature: 'opaque-signed-thinking' },
      { type: 'tool_use', id: 'call-completed', name: 'read_file', input: { path: '/workspace/gaia/corrected-file.ts' } },
    ] },
    { role: 'user', content: [
      { type: 'tool_result', tool_use_id: 'call-completed', content: 'evidence://task-alpha/result-1: exact observed contents' },
    ] },
    { role: 'assistant', content: 'The read is complete; the next operation must use its recorded evidence.' },
  ];
}

function fixture() {
  let state: RunContinuationState | null = null;
  const repository: RunContinuationRepository = {
    get: async () => state && structuredClone(state),
    releaseTransientMedia: async () => [],
    save: async value => {
      assert.equal(value.revision, state?.revision ?? 0);
      state = structuredClone({ ...value, revision: value.revision + 1 });

      return structuredClone(state);
    },
  };
  const factory = new RunExecutionSessionFactoryImpl(repository,
    { getActiveCheckpointForRun: async () => null } as never,
    new AesGcmRunApprovalContinuationProtector({ getOptionalString: () => 'ab'.repeat(32) } as never), {
      storeStructuredMedia: async (value: unknown) => structuredClone(value),
      resolveStructuredMedia: async (value: unknown) => structuredClone(value),
    } as never);

  return {
    state: () => structuredClone(state),
    create: (signal = new AbortController().signal) => factory.create({
      authority,
      userId: 'user-1',
      signal,
      settings: { durable: true, maxToolCallRounds: null, context: { mode: 'auto' } },
    }),
  };
}

function adapter(summarize: (history: readonly NativeMessage[], maxTokens: number, signal?: AbortSignal) => Promise<string>) {
  // A deterministic conservative count isolates persistence from SDK/network behavior.
  const countTokens = (items: readonly NativeMessage[]) => Promise.resolve(Buffer.byteLength(JSON.stringify(items), 'utf8'));

  return new PortableContextAdapter(180_000, 2000, anthropicContextCodec, {
    countTokens,
    maxSummaryOutputTokens: 50_000,
    countSummaryTokens: async history => await countTokens(history) + 1000,
    summarize,
  });
}

describe('Portable compaction with durable encrypted working context', () => {
  it('restores the original native input after cancellation during the first summary', async () => {
    const f = fixture();
    const controller = new AbortController();
    const original = nativeHistory();
    const before = structuredClone(original);
    const session = await f.create(controller.signal);
    let attempts = 0;
    const contextAdapter = adapter(async (_history, _maxTokens, signal) => {
      attempts++;
      assert.equal(f.state()?.revision, 1, 'The original input must be saved before summarization');
      controller.abort();
      signal?.throwIfAborted();

      return largeSummary;
    });

    await assert.rejects(session.prepareRequest(binding, original, contextAdapter), { name: 'AbortError' });
    assert.deepEqual(original, before);
    assert.deepEqual(session.getPreparedInput(), []);
    assert.equal(f.state()?.revision, 1);
    assert.equal(f.state()?.compactions, 0);
    assert(!JSON.stringify(f.state()).includes('opaque-signed-thinking'));

    const resumed = await f.create();
    let retriedHistory: readonly NativeMessage[] = [];
    const retried = await resumed.prepareRequest(binding, [], adapter(async history => {
      retriedHistory = structuredClone(history);

      return largeSummary;
    }));
    assert.deepEqual(retriedHistory, anthropicContextCodec.partition(original).history);
    assert.deepEqual(retried.slice(1), anthropicContextCodec.partition(original).recent);
    assert.equal(attempts, 1, 'Recovery must not retry the cancelled operation implicitly');
    assert.equal(f.state()?.compactions, 1);
  });

  it('keeps the last valid checkpoint when a truncated provider response contains valid summary JSON', async () => {
    const f = fixture();
    const session = await f.create();
    const saved: NativeMessage[] = [{ role: 'user', content: 'Last accepted task-alpha context' }];
    const contextAdapter = adapter(async () => {
      const response = { stop_reason: 'max_tokens' as const, text: largeSummary };
      assert.doesNotThrow(() => JSON.parse(response.text));
      ensureAnthropicTerminalResponse(response.stop_reason);

      return response.text;
    });
    await session.prepareRequest(binding, saved, contextAdapter);
    const previous = f.state();

    await assert.rejects(session.prepareRequest(binding, nativeHistory(), contextAdapter),
      error => error instanceof RunContextManagementError && error.reason === 'compaction_failed');
    assert.deepEqual(f.state(), previous);
    assert.deepEqual(session.getPreparedInput(), saved);

    const resumed = await f.create();
    assert.deepEqual(await resumed.prepareRequest(binding, [], adapter(async () => {
      throw new Error('A rejected summary must never become the replacement worker input');
    })), saved);
    assert.equal(f.state()?.compactions, 0);
  });

  it('restores an exact large summary and signed tool suffix after worker replacement', async () => {
    const f = fixture();
    const original = nativeHistory();
    const before = structuredClone(original);
    const expectedSuffix = anthropicContextCodec.partition(original).recent;
    let summaries = 0;
    const contextAdapter = adapter(async (_history, maxTokens) => {
      summaries++;
      assert(maxTokens > 8192);

      return largeSummary;
    });
    const session = await f.create();
    const prepared = await session.prepareRequest(binding, original, contextAdapter);

    assert(largeSummary.length > 8192);
    assert.deepEqual(prepared.slice(1), expectedSuffix);
    assert.deepEqual(original, before);
    assert.equal(f.state()?.compactions, 1);
    assert(!JSON.stringify(f.state()).includes('evidence://task-alpha'));

    const replacement = await f.create();
    const restored = await replacement.prepareRequest(binding,
      [{ role: 'user', content: 'Stale reconstructed history must not replace the saved provider context' }], contextAdapter);

    assert.deepEqual(restored, prepared);
    assert.deepEqual(replacement.getPreparedInput(), prepared);
    assert.equal(summaries, 1, 'The accepted summary must not be regenerated after worker replacement');
    assert.equal(f.state()?.compactions, 1);
    assert.equal(restored.flatMap(message => typeof message.content === 'string' ? [] : message.content)
      .filter(block => block.type === 'tool_use').length, 1, 'The completed tool call must not be duplicated');
  });
});
