import 'reflect-metadata';
import assert from 'node:assert/strict';
import sinon from 'sinon';
import { context, metrics, SpanKind, SpanStatusCode, trace } from '@opentelemetry/api';
import { AggregationTemporality, InMemoryMetricExporter, MeterProvider, PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import type { ResponseStreamEvent } from 'openai/resources/responses/responses.js';
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions.js';
import { ConfigService } from '@gaia-framework/config';
import { ToolRoundBudget } from '../../../domain/services/runs/ToolRoundBudget.js';
import { executeProviderChat } from '../../ai/llm/execution/ProviderChatExecution.js';
import { GoogleAIService } from '../../ai/llm/providers/google/GoogleAIService.js';
import { fetchGoogleGeneration } from '../../ai/llm/providers/google/GooglePhysicalRequestUsage.js';
import { observeAnthropic } from '../../ai/llm/providers/anthropic/AnthropicInference.js';
import { DefaultToolExecutor } from '../../ai/tools/executors/DefaultToolExecutor.js';
import { ToolProcessor } from '../../ai/tools/processing/ToolProcessor.js';
import { createOpenAICompatibleMessageCodec } from '../../models/chat/completions/OpenAICompatibleChatCompletionProtocol.js';
import { ChatCompletionService } from '../chat/ChatCompletionService.js';
import { observeChatStream, observeResponsesRequest, observeResponsesStream } from '../chat/InferenceObservation.js';
import { WinstonLoggerService } from '../logging/WinstonLoggerService.js';
import { observeInference, startInference } from './InferenceTelemetry.js';

async function* chunks<T>(...items: T[]) {
  for (const item of items) yield item;
}

async function drain(iterable: AsyncIterable<unknown>) {
  for await (const _ of iterable) { /* Exercise the provider's normal consumer. */ }
}

describe('Inference telemetry', () => {
  const sandbox = sinon.createSandbox();
  let exporter: InMemorySpanExporter;
  let traces: TracerProvider;
  let reader: PeriodicExportingMetricReader;
  let meters: MeterProvider;
  let getProvider: sinon.SinonStub;

  beforeEach(() => {
    exporter = new InMemorySpanExporter();
    traces = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });
    reader = new PeriodicExportingMetricReader({
      exporter: new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE),
    });
    meters = new MeterProvider({ readers: [reader] });
    getProvider = sandbox.stub(metrics, 'getMeterProvider').returns(meters);
    sandbox.stub(trace, 'getTracer').returns(traces.getTracer('test'));
  });

  afterEach(async () => {
    sandbox.restore();
    await Promise.all([meters.shutdown(), traces.shutdown()]);
  });

  async function captured() {
    await traces.forceFlush();
    const { resourceMetrics } = await reader.collect();
    const data = resourceMetrics.scopeMetrics.flatMap(scope => scope.metrics);
    const spans = [...exporter.getFinishedSpans()];
    const metric = (name: string) => data.find(row => row.descriptor.name === name)?.dataPoints;

    assert.doesNotMatch(JSON.stringify([data, spans.map(span => [span.name, span.attributes, span.events, span.status])]), /sensitive/);

    return { spans, metric };
  }

  it('counts a rejected context, the retry, and the post-tool continuation separately, without changing settlement', async () => {
    const executor = sandbox.createStubInstance(DefaultToolExecutor);
    executor.execute.resolves({ test: 'sensitive output' });
    const service = new ChatCompletionService(sandbox.createStubInstance(WinstonLoggerService), executor, sandbox.createStubInstance(ToolProcessor));
    const request = sandbox.stub();
    request.onFirstCall().rejects(Object.assign(new Error('sensitive exception'), { status: 400, code: 'context_length_exceeded' }));
    request.onSecondCall().resolves({
      choices: [{ finish_reason: 'tool_calls', message: { role: 'assistant', tool_calls: [
        { id: 'sensitive call', type: 'function', function: { name: 'lookup', arguments: '{}' } },
      ] } }],
      usage: { prompt_tokens: 22, completion_tokens: 5 },
    });
    request.onThirdCall().resolves({
      choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'sensitive text' } }],
      usage: { prompt_tokens: 36, completion_tokens: 13 },
    });

    const settle = sandbox.stub().resolves();
    const parent = traces.getTracer('test').startSpan('test');
    const scope = trace.setSpan(context.active(), parent);
    sandbox.stub(context, 'active').returns(scope);

    await executeProviderChat({
      service, request,
      messages: [{ role: 'user', content: 'sensitive input' }],
      codec: createOpenAICompatibleMessageCodec<ChatCompletionMessageParam>(),
      options: {
        model: 'ollama/sensitive-model',
        userId: 'sensitive user',
        messages: [],
        toolExecutionContext: {
          userId: 'sensitive user',
          onModelUsage: settle,
          execution: { durable: true, maxToolCallRounds: 2, context: { mode: 'auto' } },
          executionSession: {
            toolRoundBudget: new ToolRoundBudget(2),
            authority: { runId: 'sensitive', ownerId: 'sensitive' },
            prepareExternalTurn: async (_binding, items) => items,
            prepareRequest: async (_binding, items) => [...items],
            recoverRejectedContext: async () => [{ role: 'user', content: 'sensitive reduced' }],
            getPreparedInput: () => [],
          },
        },
      },
      toMessage: () => ({ role: 'assistant', content: [] }),
    });

    const { spans, metric } = await captured();
    parent.end();

    sinon.assert.calledThrice(request);
    sinon.assert.calledOnce(executor.execute);
    sinon.assert.calledThrice(settle);
    assert.deepEqual(spans.map(span => span.attributes['gaia.outcome']), ['failed', 'completed', 'completed']);
    assert(spans.every(span => span.parentSpanContext?.spanId === parent.spanContext().spanId && span.kind === SpanKind.CLIENT));
    assert.equal(spans[0].status.code, SpanStatusCode.ERROR);
    assert.equal(spans[0].attributes['gaia.token_usage'], 'missing');
    assert.equal(metric('gen_ai.client.inference.usage.input_tokens')?.[0].value, 58);
    assert.equal(metric('gen_ai.client.inference.usage.output_tokens')?.[0].value, 18);
    assert.equal(metric('gaia.model.reported_cost_microunits'), undefined);
  });

  it('separates first event and first non-reasoning text and drains the final usage snapshot', async () => {
    const events = chunks(
      { choices: [{ delta: { content: null, reasoning: 'sensitive' } }] },
      { choices: [{ delta: { content: 'sensitive' } }] },
      { choices: [{ delta: { content: 'sensitive' }, finish_reason: 'stop' }], usage: { prompt_tokens: 2 } },
      { choices: [], usage: { prompt_tokens: 4, completion_tokens: 6, completion_tokens_details: { reasoning_tokens: 2 } } },
    );

    await drain(await observeChatStream('azure/sensitive', async () => events));

    const { spans, metric } = await captured();
    assert.equal(spans.length, 1);
    assert.deepEqual(spans[0].events.map(event => event.name), ['gaia.model.first_chunk', 'gaia.model.first_text']);
    assert.equal(metric('gen_ai.client.inference.usage.input_tokens')?.[0].value, 4);
    assert.equal(metric('gen_ai.client.inference.usage.output_tokens')?.[0].value, 6);
    assert.equal(metric('gen_ai.client.inference.usage.reasoning.output_tokens')?.[0].value, 2);
    const histogram = metric('gen_ai.client.inference.duration')?.[0].value;
    assert(histogram && typeof histogram === 'object' && 'buckets' in histogram);
    assert(histogram.buckets.boundaries.includes(0.025));
    assert(histogram.buckets.boundaries.includes(1200));
  });

  it('counts one Responses terminal event, including failure, early close, and missing terminal', async () => {
    const stream = (...events: unknown[]) => observeResponsesStream('openai/gpt-sensitive',
      async () => chunks(...events as ResponseStreamEvent[]));

    await drain(await stream(
      { type: 'response.created' },
      { type: 'response.function_call_arguments.done' },
      { type: 'response.completed', response: { usage: { input_tokens: 7, output_tokens: 9 } } },
    ));
    await drain(await stream({ type: 'response.failed', response: { usage: { input_tokens: 5 } } }));
    await drain(await stream({ type: 'response.created' }));
    for await (const _ of await stream({ type: 'response.output_text.delta', delta: 'sensitive' })) break;

    const { spans, metric } = await captured();
    assert.deepEqual(spans.map(span => span.attributes['gaia.outcome']), ['completed', 'failed', 'incomplete', 'cancelled']);
    assert.deepEqual(spans.map(span => span.attributes['gaia.token_usage']), ['complete', 'partial', 'missing', 'missing']);
    assert.equal(spans.filter(span => span.events.some(event => event.name === 'gaia.model.first_text')).length, 1);
    assert.equal(metric('gen_ai.client.inference.usage.input_tokens')?.[0].value, 12);
    assert.equal(metric('gen_ai.client.inference.usage.output_tokens')?.[0].value, 9);
  });

  it('observes each Google HTTP continuation without adding the merged SDK snapshot', async () => {
    const config = sandbox.createStubInstance(ConfigService);
    config.getOptionalString.returns('fixture');
    const processor = sandbox.createStubInstance(ToolProcessor);
    processor.getSchemasForTools.returns([]);
    const service = new GoogleAIService(sandbox.createStubInstance(WinstonLoggerService), processor, config);
    const send = sandbox.stub(globalThis, 'fetch');
    const metadata = (n: number) => ({ promptTokenCount: n, candidatesTokenCount: 2, thoughtsTokenCount: 1 });
    send.onFirstCall().resolves(Response.json({ usageMetadata: metadata(10), candidates: [{ finishReason: 'CONTINUATION' }] }));
    send.onSecondCall().resolves(Response.json({ usageMetadata: metadata(12), candidates: [{ finishReason: 'STOP' }] }));
    const generateContent = sandbox.stub().callsFake(async ({ config }) => {
      await (await config.httpOptions.fetch('https://example.invalid')).json();
      await (await config.httpOptions.fetch('https://example.invalid')).json();
      return { usageMetadata: metadata(22), candidates: [{ finishReason: 'STOP' }] };
    });
    Object.assign(service, { client: { models: { generateContent } } });

    const settle = sandbox.stub().resolves();
    await service.getModelResponse([], 'google/gemini-4-carbon', {
      onPhysicalModelUsage: settle, reserveAdditionalModelRequest: async () => settle, settings: { maxTokens: 1024 },
    });

    const { spans, metric } = await captured();
    sinon.assert.calledTwice(settle);
    assert.equal(spans.length, 2);
    assert.equal(metric('gen_ai.client.inference.usage.input_tokens')?.[0].value, 22);
    assert.equal(metric('gen_ai.client.inference.usage.output_tokens')?.[0].value, 6);
    assert.equal(metric('gen_ai.client.inference.usage.reasoning.output_tokens')?.[0].value, 2);
  });

  it('keeps a partial usage receipt when the response fails after a delta', async () => {
    const failure = new Error('sensitive stream failure');

    async function* interrupted() {
      yield { choices: [], usage: { prompt_tokens: 9 } };

      throw failure;
    }

    await assert.rejects(drain(await observeChatStream('openai/gpt', async () => interrupted())), error => error === failure);

    const { spans, metric } = await captured();
    assert.equal(spans.length, 1);
    assert.equal(spans[0].attributes['gaia.outcome'], 'failed');
    assert.equal(spans[0].attributes['gaia.token_usage'], 'partial');
    assert.equal(metric('gen_ai.client.inference.usage.input_tokens')?.[0].value, 9);
  });

  it('observes a Google SSE hop without changing bytes, charging twice or treating reasoning as text', async () => {
    const data = [
      { candidates: [{ content: { parts: [{ thought: true, text: 'sensitive' }] } }] },
      { usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 5 }, candidates: [{ finishReason: 'STOP' }] },
    ].map(event => 'data: ' + JSON.stringify(event) + '\r\n\r\n').join('');
    const send = sandbox.stub(globalThis, 'fetch');
    send.onFirstCall().resolves(new Response(data, { headers: { 'Content-Type': 'text/event-stream' } }));
    send.onSecondCall().resolves(Response.json({ error: 'sensitive' }, { status: 429 }));
    const settle = sandbox.stub().resolves();

    const success = await fetchGoogleGeneration('vertex/gemini-test', true, 'https://example.invalid', undefined, settle);
    assert.equal(await success.text(), data);
    sinon.assert.calledOnce(settle);

    const failure = await fetchGoogleGeneration('vertex/gemini-test', false, 'https://example.invalid', undefined, settle);
    assert.equal(failure.status, 429);
    await failure.json();

    const { spans, metric } = await captured();
    assert.deepEqual(spans.map(span => span.attributes['gaia.outcome']), ['completed', 'failed']);
    assert.equal(spans[0].attributes['gen_ai.provider.name'], 'gcp.vertex_ai');
    assert.equal(typeof spans[0].attributes['gen_ai.response.time_to_first_chunk'], 'number');
    assert.equal(metric('gaia.model.time_to_first_text'), undefined);
    assert.equal(metric('gen_ai.client.inference.usage.input_tokens')?.[0].value, 3);
    assert.equal(metric('gen_ai.client.inference.usage.output_tokens')?.[0].value, 5);
  });

  it('counts an Anthropic SDK final message once and keeps cached reads and writes in the input total', async () => {
    const message = { stop_reason: 'end_turn', usage: { input_tokens: 7, cache_read_input_tokens: 2, cache_creation_input_tokens: 3, output_tokens: 4 } };
    const stream = observeAnthropic('anthropic/claude-sensitive', () => ({
      currentMessage: undefined,
      abort: sandbox.stub(),
      finalMessage: sandbox.stub().resolves(message),
      [Symbol.asyncIterator]: () => chunks({ type: 'message_stop' as const }),
    }));

    await drain(stream);
    await stream.finalMessage();
    stream.abort();

    const { spans, metric } = await captured();
    assert.equal(spans.length, 1);
    assert.equal(metric('gen_ai.client.inference.usage.input_tokens')?.[0].value, 12);
    assert.equal(metric('gen_ai.client.inference.usage.cache_read.input_tokens')?.[0].value, 2);
  });

  it('keeps aborts, unknown totals and explicit zero or known costs distinct', async () => {
    const failure = new DOMException('sensitive payload', 'AbortError');
    await assert.rejects(observeResponsesRequest('private/sensitive', () => Promise.reject(failure)), error => error === failure);

    const attempt = startInference('private/sensitive', 'chat', false);
    attempt?.finish({ usage: { inputTokens: 0, outputTokens: -4, costMicroUnits: 3 } });
    attempt?.finish({ usage: { inputTokens: 100 } });

    const { spans, metric } = await captured();
    assert.equal(spans[0].attributes['gaia.outcome'], 'cancelled');
    assert.equal(spans[1].attributes['gaia.token_usage'], 'partial');
    assert.equal(spans[1].attributes['gaia.cost_reported'], true);
    assert.equal(metric('gen_ai.client.inference.usage.output_tokens'), undefined);
    assert.equal(metric('gen_ai.client.inference.usage.input_tokens')?.[0].value, 0);
    assert.equal(metric('gaia.model.reported_cost_microunits')?.[0].value, 3);
  });

  it('isolates instrument creation and summary failures from provider calls', async () => {
    const response = { status: 'completed' };
    const dispatch = sandbox.stub().resolves(response);
    assert.equal(await observeInference('openai/gpt', dispatch, () => { throw new Error('invalid usage'); }), response);

    const second = new MeterProvider();
    getProvider.returns(second);
    sandbox.stub(second, 'getMeter').throws(new Error('meter unavailable'));
    try {
      assert.equal(await observeResponsesRequest('openai/gpt', dispatch), response);
      sinon.assert.calledTwice(dispatch);
    } finally {
      await second.shutdown();
    }
  });
});
