import 'reflect-metadata';
import assert from 'node:assert/strict';
import { ConfigService } from '@gaia-framework/config';
import OpenAI from 'openai';
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions.js';
import sinon from 'sinon';
import { RunExecutionSessionFactoryImpl } from '../../../src/core/application/services/runs/RunExecutionSessionFactoryImpl.js';
import { RunRecoveryRequiredError } from '../../../src/core/domain/errors/RunRecoveryRequiredError.js';
import type { BuiltInRunApprovalProvider, RunApprovalCheckpoint } from '../../../src/core/domain/models/runs/RunApproval.js';
import type { RunContinuationState } from '../../../src/core/domain/models/runs/RunContinuationState.js';
import { RunSteeringSource, type RunSteeringRequest } from '../../../src/core/domain/services/runs/RunSteering.js';
import type { RecordProviderToolInvocationInput } from '../../../src/core/domain/services/tools/ToolInvocationService.js';
import { OpenAIResponsesContextAdapter } from '../../../src/core/infrastructure/ai/llm/context/OpenAIResponsesContextAdapter.js';
import { steeringUserMessage } from '../../../src/core/infrastructure/ai/llm/context/codecs/RunSteeringCodec.js';
import { executeProviderChat } from '../../../src/core/infrastructure/ai/llm/execution/ProviderChatExecution.js';
import { OpenAIResponsesApiService } from '../../../src/core/infrastructure/ai/llm/providers/openai/responses/OpenAIResponsesApiService.js';
import { DefaultToolExecutor } from '../../../src/core/infrastructure/ai/tools/executors/DefaultToolExecutor.js';
import { ToolProcessor } from '../../../src/core/infrastructure/ai/tools/processing/ToolProcessor.js';
import { createOpenAICompatibleMessageCodec } from '../../../src/core/infrastructure/models/chat/completions/OpenAICompatibleChatCompletionProtocol.js';
import type { ChatCompletionService } from '../../../src/core/infrastructure/services/chat/ChatCompletionService.js';
import { ResponsesApiStreamService } from '../../../src/core/infrastructure/services/chat/ResponsesApiStreamService.js';
import { WinstonLoggerService } from '../../../src/core/infrastructure/services/logging/WinstonLoggerService.js';
import { AesGcmRunApprovalContinuationProtector } from '../../../src/core/infrastructure/services/runs/approval/AesGcmRunApprovalContinuationProtector.js';
import { DefaultRunApprovalService } from '../../../src/core/infrastructure/services/runs/approval/DefaultRunApprovalService.js';

const binding = { provider: 'chat_completions' as const, model: 'fixture', codecVersion: 1 };
const input = {
  authority: { runId: 'run-1', ownerId: 'worker-1' },
  userId: 'actor-1',
  steeringConversation: 'conversation-1',
  settings: { durable: true, maxToolCallRounds: null, context: { mode: 'disabled' as const } },
  signal: new AbortController().signal,
};
const direction = { sequence: 1, text: 'Leave the schema unchanged.' };

function fixture() {
  let checkpoint: RunApprovalCheckpoint | null = null;
  let state: RunContinuationState | null = null;
  let fenced = false;
  const registry = new RunSteeringSource(steeringUserMessage);
  const factory = new RunExecutionSessionFactoryImpl({
    get: async () => state && structuredClone(state),
    save: async value => {
      if (fenced) throw new RunRecoveryRequiredError();
      assert.equal(value.revision, state?.revision ?? 0);
      state = structuredClone({ ...value, revision: value.revision + 1 });

      return structuredClone(state);
    },
  }, { getActiveCheckpointForRun: async () => checkpoint } as never,
    new AesGcmRunApprovalContinuationProtector({ getOptionalString: () => 'ab'.repeat(32) } as never), {
      storeStructuredMedia: async (value: unknown) => structuredClone(value),
      resolveStructuredMedia: async (value: unknown) => structuredClone(value),
    } as never, undefined, undefined, undefined, undefined, undefined, undefined, registry);

  return {
    factory,
    registry,
    state: () => state,
    fence: () => { fenced = true; },
    checkpoint: (value: RunApprovalCheckpoint | null) => { checkpoint = value; },
  };
}

describe('Durable Code steering', () => {
  const instruction = 'User update to the current task. Follow this latest direction where it differs from my earlier request.\n\n'
    + direction.text;
  const text = 'My updates to the current task, in order. Apply them together. If they conflict, use the latest direction.\n\n'
    + 'User update 1\nLeave the schema unchanged.\n\nUser update 2\nRun the focused tests.';
  const messages: Record<BuiltInRunApprovalProvider, unknown> = {
    chat_completions: { role: 'user', content: text },
    openai_responses: { type: 'message', role: 'user', content: text },
    anthropic_messages: { role: 'user', content: text },
    google_generate_content: { role: 'user', parts: [{ text }] },
    vertex_generate_content: { role: 'user', parts: [{ text }] },
  };

  for (const [provider, message] of Object.entries(messages)) {
    it('persists one ordered user batch through a lost acknowledgement and restart for ' + provider, async () => {
      const f = fixture();
      const calls: RunSteeringRequest[] = [];
      const route = { ...binding, provider: provider as BuiltInRunApprovalProvider };
      let acknowledgedState: RunContinuationState | null = null;
      f.registry.register(async request => {
        calls.push(request);
        if (request.acknowledgeOnly) {
          acknowledgedState = f.state();
          throw new Error('Acknowledgement unavailable');
        }
        return request.after ? [] : [direction, { sequence: 2, text: 'Run the focused tests.' }];
      });

      const session = await f.factory.create(input);
      const current = await session.prepareRequest(route, ['original']);
      assert.deepEqual(current, ['original', message]);
      assert.equal(f.state()?.steeringSequence, 2);
      assert.equal(f.state(), acknowledgedState);
      assert.equal(JSON.stringify(f.state()).includes(direction.text), false);
      const replacement = await f.factory.create(input);
      assert.deepEqual(await replacement.prepareRequest(route, ['stale']), current);

      const scope = { actor: input.userId, conversation: input.steeringConversation, runId: input.authority.runId };
      assert.deepEqual(calls, [
        { ...scope, after: 0 },
        { ...scope, after: 2, acknowledgeOnly: true },
        { ...scope, after: 2, acknowledgeOnly: true },
        { ...scope, after: 2 },
      ]);
    });
  }

  it('retries only a lost receipt and never repeats the instructions on a later request', async () => {
    const f = fixture();
    let receipts = 0;
    const reads: number[] = [];
    f.registry.register(async request => {
      if (request.acknowledgeOnly) {
        assert.equal(request.after, f.state()?.steeringSequence);
        if (++receipts === 1) throw new Error('Lost receipt');
        return [];
      }
      reads.push(request.after);
      return request.after ? [] : [direction];
    });

    const session = await f.factory.create(input);
    const prepared = await session.prepareRequest(binding, ['original']);
    const next = [...prepared, 'tool result'];
    assert.deepEqual(await session.prepareRequest(binding, next), next);
    assert.deepEqual(reads, [0, 1]);
    assert.equal(receipts, 2);
  });

  it('abandons a stale read if the steering owner has been replaced', async () => {
    const f = fixture();
    f.registry.register(async () => {
      f.registry.register(async () => []);
      return [direction];
    });

    const session = await f.factory.create(input);
    assert.deepEqual(await session.prepareRequest(binding, ['original']), ['original']);
    assert.equal(f.state()?.steeringSequence, undefined);
  });

  it('skips receipt retries when the run is cancelled', async () => {
    const f = fixture();
    const controller = new AbortController();
    let receipts = 0;
    f.registry.register(async request => {
      if (!request.acknowledgeOnly) return [direction];
      receipts++;
      controller.abort();
      throw new Error('Lost receipt');
    });

    const session = await f.factory.create({ ...input, signal: controller.signal });
    await assert.rejects(session.prepareRequest(binding, ['original']), { name: 'AbortError' });
    assert.equal(receipts, 1);
  });

  it('leaves new instructions pending when cancelled during initial compaction', async () => {
    const f = fixture();
    const controller = new AbortController();
    const calls: RunSteeringRequest[] = [];
    f.registry.register(async request => {
      calls.push(request);
      return [direction];
    });
    const settings = { ...input.settings, context: { mode: 'auto' as const } };
    const session = await f.factory.create({ ...input, settings, signal: controller.signal });
    await assert.rejects(session.prepareRequest(binding, Array(8).fill('prior'), {
      contextWindowTokens: 100, reservedOutputTokens: 10,
      countTokens: async items => items.length * 10,
      compact: async items => {
        controller.abort();
        return ['summary', items[items.length - 1]];
      },
    }));
    assert.equal(calls.length, 1);
    assert.equal(f.state()?.steeringSequence, undefined);
  });

  it('delivers only after a tool batch, at the next real provider request, without replaying the tool', async () => {
    const f = fixture();
    let finished = false;
    let executions = 0;
    const requests: ChatCompletionMessageParam[][] = [];
    f.registry.register(async request => finished && request.after === 0 ? [direction] : []);
    const session = await f.factory.create(input);
    const completion = {
      id: 'result', object: 'chat.completion' as const, created: 0, model: 'fixture',
      choices: [{ index: 0, finish_reason: 'stop' as const, logprobs: null,
        message: { role: 'assistant' as const, content: 'Finished' } }],
    };
    const toolCall = {
      role: 'assistant', content: null,
      tool_calls: [{ type: 'function', id: 'read-1', function: { name: 'read', arguments: '{}' } }],
    };
    const toolResult = { role: 'tool', content: 'Field notes', tool_call_id: 'read-1' };
    const secondToolCall = {
      ...toolCall, tool_calls: [{ ...toolCall.tool_calls[0], id: 'read-2' }],
    };
    const secondResult = { ...toolResult, tool_call_id: 'read-2', content: 'More notes' };
    const service = {
      getToolDefinitions: () => [],
      getChatCompletion: async (_request: unknown, messages: ChatCompletionMessageParam[]) => {
        requests.push(structuredClone(messages));
        if (executions === 2) return completion;
        return { ...completion, choices: [{ message: finished ? secondToolCall : toolCall }] };
      },
      handleApprovalAwareToolCompletionResponse: async () => {
        executions++;
        finished = true;
        const messages = executions === 1 ? [toolCall, toolResult] : [secondToolCall, secondResult];
        return { kind: 'continued', messages, continuationTurns: [] };
      },
    } as unknown as ChatCompletionService;
    const original = { role: 'user' as const, content: 'Read the notes' };

    await executeProviderChat<ChatCompletionMessageParam>({
      modelInfo: {
        id: 'fixture', type: 'llm', provider: 'fixture', providerModel: 'fixture',
        displayName: 'Fixture', maxContextLength: 8192, maxOutputTokens: 256,
      },
      messages: [original],
      options: {
        model: 'fixture', userId: input.userId, runId: input.authority.runId, messages: [],
        toolExecutionContext: { userId: input.userId, execution: input.settings, executionSession: session },
      },
      codec: createOpenAICompatibleMessageCodec<ChatCompletionMessageParam>(),
      service,
      request: async () => completion,
      toMessage: message => ({ role: 'assistant', content: [{ type: 'text', text: message.content ?? '' }] }),
    });

    assert.equal(executions, 2);
    const steered = [original, toolCall, toolResult, { role: 'user', content: instruction }];
    assert.deepEqual(requests, [[original], steered, [...steered, secondToolCall, secondResult]]);
  });

  const deployments = [
    { model: 'openai/gpt-5.4', baseURL: 'https://api.openai.com/v1/' },
    { model: 'azure/team', baseURL: 'https://example.services.ai.azure.com/openai/v1/' },
  ];
  for (const { model, baseURL, stream } of deployments.flatMap(item => [true, false].map(stream => ({ ...item, stream })))) {
    it(`keeps guidance in Responses requests and approval checkpoints for ${model} (stream=${stream})`, async () => {
      const f = fixture();
      const executor = sinon.createStubInstance(DefaultToolExecutor);
      executor.execute.resolves({ result: 'Field notes' });
      f.registry.register(async request => executor.execute.called && !request.after ? [direction] : []);
      const session = await f.factory.create(input);
      const submitted: unknown[][] = [];
      const client = new OpenAI({
        baseURL, apiKey: 'unit-test-only', maxRetries: 0,
        fetch: async (_url, init) => {
          const { input: items, stream: requestStream } = JSON.parse(String(init?.body));
          assert.equal(!!requestStream, stream);
          submitted.push(items);
          const index = submitted.length;
          assert.ok(index <= 3, 'unexpected extra provider request');
          const output = index < 3
            ? [{ type: 'function_call', name: 'read', call_id: 'read-' + index, arguments: '{}' }]
            : [{ type: 'message', role: 'assistant', status: 'completed',
              content: [{ type: 'output_text', text: 'Finished', annotations: [] }] }];
          const response = { id: 'response-' + index, output, object: 'response', status: 'completed' };
          if (!stream) return Response.json(response);

          const events = [
            index < 3 ? { type: 'response.output_item.done', item: output[0], output_index: 0 }
              : { type: 'response.output_text.delta', delta: 'Finished', item_id: 'answer' },
            { type: 'response.completed', response },
          ];
          return new Response(events.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join(''),
            { headers: { 'content-type': 'text/event-stream' } });
        },
      });
      const approvals = sinon.createStubInstance(DefaultRunApprovalService);
      approvals.evaluateToolCallBatch.resolves({ kind: 'allow' });
      const processor = sinon.createStubInstance(ToolProcessor);
      processor.toTools.returns([]);
      const config = sinon.createStubInstance(ConfigService);
      config.getNumber.returns(5);
      const logger = sinon.createStubInstance(WinstonLoggerService);
      const service = new OpenAIResponsesApiService(logger,
        client, executor, processor, config, {
          defaultSystemMessage: 'Task', memoryMessagePrefix: 'Memory', conversationRecapInstructions: 'Recap',
        }, approvals);

      const params = {
        model, messages: [{ role: 'user' as const, content: 'Read the notes' }],
        userId: input.userId, runId: input.authority.runId, conversationId: input.steeringConversation,
        toolExecutionContext: { userId: input.userId, execution: input.settings, executionSession: session },
      };
      const models = [{
        id: model, type: 'llm' as const, provider: model.split('/')[0], providerModel: 'fixture',
        displayName: 'Fixture', maxContextLength: 8192, maxOutputTokens: 256,
      }];

      if (stream) {
        const record = async ({ providerToolCallId, functionName, status }: RecordProviderToolInvocationInput) => ({
          type: 'tool_invocation' as const, toolInvocationId: providerToolCallId, toolId: functionName,
          functionName, status: status ?? 'started' as const,
        });
        const streaming = new ResponsesApiStreamService(config, logger, executor, approvals, {
          recordProviderToolInvocation: record, updateProviderToolInvocation: record,
          pruneProviderRefsForTerminalRuns: async () => 0,
        });
        const events = streaming.getResponseStream(
          (request, options, diagnostics) => service.getResponseStream(request, options, models, diagnostics),
          params, { contextAdapter: new OpenAIResponsesContextAdapter(client, 'fixture', 8192, 256) },
        );
        let completed = 0;
        for await (const event of events) {
          assert.notEqual(event.event, 'error');
          if (event.event === 'message.completed') completed++;
        }
        assert.equal(completed, 1);
      } else {
        const result = await service.getResponse(params, undefined, models);
        assert.equal(result.kind, 'completed');
      }

      sinon.assert.calledTwice(executor.execute);
      const checkpoint = approvals.evaluateToolCallBatch.secondCall.args[0];
      assert.equal(checkpoint.baseMessageCount, 0);
      assert.deepEqual(submitted.map(items => items.length), [1, 4, 6]);
      const guidance = { type: 'message', role: 'user', content: instruction };
      assert.deepEqual(submitted[1][3], guidance);
      assert.deepEqual(submitted[2].slice(0, 4), submitted[1]);
      assert.deepEqual(checkpoint.continuationDelta[3], guidance);
    });
  }

  it('skips ordinary Assistant traffic and defers pending approvals and unfinished batches', async () => {
    const f = fixture();
    const calls: RunSteeringRequest[] = [];
    const detach = f.registry.register(async () => { throw new Error('Old registration'); });
    const unregister = f.registry.register(async request => {
      calls.push(request);
      return request.after ? [] : [direction];
    });
    detach();

    const assistant = await f.factory.create({ ...input, steeringConversation: undefined });
    await assistant.prepareRequest(binding, ['original']);
    const session = await f.factory.create(input);
    f.checkpoint({ status: 'waiting', toolCalls: [] } as unknown as RunApprovalCheckpoint);
    await session.prepareRequest(binding, ['original']);
    f.checkpoint({ status: 'executing', toolCalls: [{ executionStatus: 'executing' }] } as RunApprovalCheckpoint);
    await session.prepareRequest(binding, ['original']);
    assert.equal(calls.length, 0);

    f.checkpoint({ status: 'executing', toolCalls: [{ executionStatus: 'succeeded' }] } as RunApprovalCheckpoint);
    const current = await session.prepareRequest(binding, ['original', 'tool result']);
    assert.deepEqual(current, ['original', 'tool result', { role: 'user', content: instruction }]);
    unregister();
    await session.prepareRequest(binding, current);
    assert.equal(calls.length, 2);
  });

  it('preserves the encrypted initial input on first compaction failure and counts the new batch', async () => {
    const f = fixture();
    const cursors: number[] = [];
    f.registry.register(async request => {
      cursors.push(request.after);
      return request.after ? [] : [direction];
    });
    const settings = { ...input.settings, context: { mode: 'auto' as const } };
    const session = await f.factory.create({ ...input, settings });
    const adapter = {
      contextWindowTokens: 100, reservedOutputTokens: 10,
      countTokens: async (items: readonly unknown[]) => items.length * 10,
      compact: async () => { throw new Error('Offline'); },
    };
    await assert.rejects(session.prepareRequest(binding, Array(8).fill('prior'), adapter));
    assert.equal(f.state()?.steeringSequence, undefined);
    const resumed = await f.factory.create({ ...input, settings });
    const compacted = await resumed.prepareRequest(binding, ['stale'], {
      ...adapter,
      compact: async items => ['summary', items[items.length - 1]],
    });
    assert.deepEqual(cursors, [0, 0, 1]);
    assert.equal(f.state()?.steeringSequence, 1);
    assert.equal(f.state()?.compactions, 1);
    assert.deepEqual(compacted, ['summary', { role: 'user', content: instruction }]);
  });

  it('uses canonical external messages, leaving native input untouched unless the adapter provides a codec', async () => {
    const f = fixture();
    const route = { ...binding, provider: 'external:custom' as const };
    f.registry.register(async request => request.acknowledgeOnly ? [] : [
      { ...direction, sequence: request.after + 1 },
    ]);
    const session = await f.factory.create(input);
    assert.deepEqual(await session.prepareExternalTurn(route, [], true), []);
    assert.deepEqual(await session.prepareExternalTurn(route, [], false), [
      { role: 'user', content: [{ type: 'text', text: instruction }] },
    ]);
    const original = ['native input'];
    assert.deepEqual(await session.prepareRequest(route, original), original);
    const current = await session.prepareRequest(route, original, {
      reservedOutputTokens: 0, countTokens: async () => 1, compact: async items => [...items],
      steeringUserMessage: value => 'encoded ' + value,
    });
    assert.deepEqual(current, [...original, 'encoded ' + instruction]);
    assert.equal(f.state()?.steeringSequence, 2);
  });

  for (const failure of ['aborted', 'fenced', 'out of order', 'blank', 'oversize']) {
    it('does not acknowledge input from a ' + failure + ' request', async () => {
      const f = fixture();
      const calls: RunSteeringRequest[] = [];
      const controller = new AbortController();
      f.registry.register(async request => {
        calls.push(request);
        if (failure === 'aborted') controller.abort();
        if (failure === 'fenced') f.fence();
        if (failure === 'out of order') return [{ ...direction, sequence: 2 }];
        if (failure === 'blank') return [{ ...direction, text: ' ' }];
        if (failure === 'oversize') return [{ ...direction, text: 'x'.repeat(4001) }];

        return [direction];
      });
      const session = await f.factory.create({ ...input, signal: controller.signal });
      await assert.rejects(session.prepareRequest(binding, ['original']),
        failure === 'aborted' ? { name: 'AbortError' } : RunRecoveryRequiredError);
      assert.equal(calls.length, 1);
      assert.equal(f.state(), null);
    });
  }
});
