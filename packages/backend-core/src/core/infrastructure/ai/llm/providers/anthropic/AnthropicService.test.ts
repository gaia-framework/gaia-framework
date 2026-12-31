import assert from 'node:assert/strict';
import { expect } from 'chai';
import sinon from 'sinon';
import type Anthropic from '@anthropic-ai/sdk';
import { ConfigService } from '@gaia-framework/config';
import { AnthropicService } from './AnthropicService.js';
import { anthropicToolResultProjector } from '../../context/codecs/RunToolResultCodecs.js';
import { anthropicModelInfo } from './AnthropicConfig.js';
import { ToolProcessor } from '../../../tools/processing/ToolProcessor.js';
import type { LoggerService } from '../../../../../domain/ports/services/LoggerService.js';

describe('AnthropicService explicit effort', () => {
  const sandbox = sinon.createSandbox();

  afterEach(() => sandbox.restore());

  const outputSchema = { name: 'private_review', schema: { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'], additionalProperties: false } };

  for (const streaming of [false, true]) {
    for (const tools of [false, true]) {
      it(`maps schema and effort for ${streaming ? 'streaming' : 'buffered'} ${tools ? 'tool-capable' : 'plain'} tool-free requests`, async () => {
        const { service, stream } = fixture();
        const model = anthropicModelInfo.find(candidate => candidate.providerModel === 'claude-sonnet-4-6')!;
        const controller = new AbortController();

        if (streaming && tools) service.createToolMessageStream([], model, [], undefined, 1024, controller.signal, 'low', outputSchema);
        else if (streaming) service.createMessageStream([], model.id, undefined, 1024, controller.signal, 'low', outputSchema);
        else if (tools) await service.createToolMessage([], model, [], undefined, 1024, controller.signal, 'low', outputSchema);
        else await service.createMessage([], model.id, undefined, 1024, controller.signal, 'low', outputSchema);

        const request = stream;

        expect(request.firstCall.args[0].output_config).to.deep.equal({ effort: 'low', format: { type: 'json_schema', schema: outputSchema.schema } });
        expect(request.firstCall.args[0].max_tokens).to.equal(1024);
        expect(request.firstCall.args[1]).to.deep.equal({ signal: controller.signal });
      });
    }
  }

  it('uses SDK streams for default tool and plain answers above the non-streaming ceiling', async () => {
    const { service, stream, create } = fixture();
    const model = anthropicModelInfo.find(candidate => candidate.providerModel === 'claude-sonnet-5-5')!;

    await service.createMessage([], model.id);
    await service.createToolMessage([], model);
    service.createMessageStream([], model.id);
    service.createToolMessageStream([], model);

    sinon.assert.notCalled(create);
    sinon.assert.callCount(stream, 4);

    for (const request of stream.getCalls()) {
      expect(request.args[0].max_tokens).to.equal(128_000);
    }
  });

  it('rejects schema plus actual tool declarations before dispatch', async () => {
    const { service, create, toolProcessor } = fixture();

    toolProcessor.getSchemasForTools.returns([{ name: 'lookup', description: 'lookup', parameters: { type: 'object', properties: {} } }]);

    const model = anthropicModelInfo[0]!;
    let failure: unknown;

    try { await service.createToolMessage([], model, undefined, undefined, 1024, undefined, undefined, outputSchema); }
    catch (error) { failure = error; }

    expect(failure).to.be.instanceOf(Error);
    sinon.assert.notCalled(create);
  });

  for (const streaming of [false, true]) {
    for (const tools of [false, true]) {
      for (const providerModel of ['claude-sonnet-5', 'claude-haiku-4-5-20251001']) {
        it(`${streaming ? 'streaming' : 'buffered'} ${tools ? 'tool' : 'plain'} ${providerModel} uses only supported explicit effort`, async () => {
          const { service, stream } = fixture();
          const model = anthropicModelInfo.find(candidate => candidate.providerModel === providerModel)!;
          const controller = new AbortController();

          // The optional setting follows the signal without changing existing service argument positions.
          if (streaming && tools) service.createToolMessageStream([], model, [], undefined, 4096, controller.signal, 'low');
          else if (streaming) service.createMessageStream([], model.id, undefined, 4096, controller.signal, 'low');
          else if (tools) await service.createToolMessage([], model, [], undefined, 4096, controller.signal, 'low');
          else await service.createMessage([], model.id, undefined, 4096, controller.signal, 'low');

          const request = stream;

          sinon.assert.calledOnce(request);

          const [body, options] = request.firstCall.args;

          expect(options).to.deep.equal({ signal: controller.signal });
          expect(body.output_config).to.deep.equal(providerModel === 'claude-sonnet-5' ? { effort: 'low' } : undefined);
          expect(body.max_tokens).to.equal(4096);
          expect(body.thinking).to.deep.equal(providerModel === 'claude-sonnet-5' ? undefined : { type: 'enabled', budget_tokens: 4095 });
        });
      }
    }
  }

  for (const effort of ['xhigh', 'max'] as const) {
    it(`forwards explicit ${effort} for a model that supports it`, async () => {
      const { service, stream } = fixture();

      await service.createMessage([], 'anthropic/claude-sonnet-5', undefined, 4096, undefined, effort);

      expect(stream.firstCall.args[0].output_config).to.deep.equal({ effort });
    });
  }

  for (const effort of [undefined, 'none', 'minimal'] as const) {
    it(`leaves existing defaults unchanged for unsupported or unset effort ${effort}`, async () => {
      const { service, stream } = fixture();

      await service.createMessage([], 'anthropic/claude-sonnet-5', undefined, 4096, undefined, effort);

      expect(stream.firstCall.args[0].output_config).to.be.undefined;
    });
  }

  for (const effort of ['medium', 'high'] as const) {
    it(`forwards explicit ${effort} for a known adaptive model`, async () => {
      const { service, stream } = fixture();

      await service.createMessage([], 'anthropic/claude-sonnet-4-6', undefined, 4096, undefined, effort);

      expect(stream.firstCall.args[0].output_config).to.deep.equal({ effort });
      expect(stream.firstCall.args[0].thinking).to.deep.equal({ type: 'adaptive' });
    });
  }

  it('counts and sends a retained Code screenshot as one native tool image without changing history', async () => {
    const { service, stream, client } = fixture();
    const model = anthropicModelInfo.find(entry => entry.providerModel === 'claude-opus-5-6')!;
    const count = sandbox.stub(client.messages, 'countTokens').resolves({ input_tokens: 900 } as never);
    const data = '/9j/' + 'ABCD'.repeat(12_000) + '/9k=';
    const value = [{ type: 'input_image', image_url: 'data:image/jpeg;base64,' + data, detail: 'high' }];
    const assistant: Anthropic.Messages.MessageParam = {
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: '', signature: 'signed' },
        { type: 'tool_use', name: 'code_browser', id: 'capture', input: { op: 'screenshot' } },
      ],
    };
    const original: Anthropic.Messages.MessageParam[] = [
      assistant,
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'capture', content: 'preview' }] },
    ];
    const projection = anthropicToolResultProjector(original, [{
      reference: { runId: 'run', checkpointId: 'checkpoint', providerCallId: 'capture' },
      toolName: 'code_browser',
      value,
    }]);
    const history = projection.apply(new Map([['capture', value]]));
    const stored = structuredClone(history);

    assert.equal(await service.countTokens(history, model), 900);
    await service.createToolMessage(history, model);
    service.createToolMessageStream(history, model);

    const expected = [assistant, { role: 'user', content: [{
      type: 'tool_result',
      tool_use_id: 'capture',
      content: [{ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data } }],
    }] }];

    assert.deepEqual(count.firstCall.args[0].messages, expected);
    assert.deepEqual(stream.firstCall.args[0].messages, expected);
    assert.deepEqual(stream.secondCall.args[0].messages, expected);
    assert.deepEqual(history, stored);
  });

  it('preserves signed blocks and applies the same 5.6 replay controls to token counts and generation', async () => {
    const { service, stream, client } = fixture();
    const model = anthropicModelInfo.find(entry => entry.providerModel === 'claude-opus-5-6')!;
    const count = sandbox.stub(client.messages, 'countTokens').resolves({ input_tokens: 42 } as never);
    const messages: Anthropic.Messages.MessageParam[] = [
      { role: 'assistant', content: [{ type: 'thinking', thinking: '', signature: 'signed' }] },
      { role: 'user', content: 'Continue' },
    ];
    const { signal } = new AbortController();
    const headers = { 'anthropic-beta': 'thinking-binding-controls-2026-08-01' };
    const binding = { prefix_mismatch_behavior: 'drop_block' };

    assert.equal(await service.countTokens(messages, model, [], undefined, signal), 42);
    await service.createToolMessage(messages, model, [], undefined, 2048, signal, 'high');

    assert.deepEqual(count.firstCall.args[0].thinking, { type: 'adaptive', block_binding: binding });
    assert.deepEqual(count.firstCall.args[1], { signal, headers });
    assert.deepEqual(stream.firstCall.args[0].thinking, { type: 'adaptive', display: 'summarized', block_binding: binding });
    assert.deepEqual(stream.firstCall.args[0].messages, messages);
    assert.deepEqual(stream.firstCall.args[1], { signal, headers });
  });

  function fixture() {
    const config = sandbox.createStubInstance(ConfigService);

    config.getString.withArgs('ai.llm.providers.anthropic.apiKey').returns('fixture-key');

    const logger = { debug() {}, info() {}, warn() {}, error() {} } as LoggerService;
    const toolProcessor = sandbox.createStubInstance(ToolProcessor);

    toolProcessor.getSchemasForTools.returns([]);

    const service = new AnthropicService(logger, toolProcessor, config);
    const client = Reflect.get(service, 'anthropic') as Anthropic;
    const create = sandbox.stub(client.messages, 'create').resolves({} as never);
    const stream = sandbox.stub(client.messages, 'stream').returns({
      finalMessage: async () => ({ content: [], stop_reason: 'end_turn' }),
      abort: sandbox.stub(),
    } as never);

    return { service, create, stream, toolProcessor, client };
  }
});

describe('Anthropic historical summary transport', () => {
  const sandbox = sinon.createSandbox();

  afterEach(() => sandbox.restore());

  function createService() {
    const config = sandbox.createStubInstance(ConfigService);

    config.getString.returns('test-api-key');
    const service = new AnthropicService({
      debug: sandbox.stub(), info: sandbox.stub(), warn: sandbox.stub(), error: sandbox.stub(),
    }, sandbox.createStubInstance(ToolProcessor), config);
    const client = (service as unknown as { anthropic: Anthropic }).anthropic;

    return { service, client };
  }

  for (const model of anthropicModelInfo) {
    it(`collects a large ${model.providerModel} summary without tools or an explicit thinking mode`, async () => {
      const { service, client } = createService();
      const message = { content: [{ type: 'text', text: '{}' }], stop_reason: 'end_turn' };
      const stream = { finalMessage: sandbox.stub().resolves(message), abort: sandbox.stub() };
      const request = sandbox.stub(client.messages, 'stream').returns(stream as never);
      const create = sandbox.stub(client.messages, 'create');
      const controller = new AbortController();

      assert.equal(await service.summarizeContext([], model, 'Summary instructions', 64_000, controller.signal), message);
      assert.deepEqual(request.firstCall.args[0], {
        model: model.providerModel, messages: [], system: 'Summary instructions', max_tokens: 64_000,
        output_config: model.supportedReasoningEfforts ? { effort: 'low' } : undefined,
      });
      assert.equal(request.firstCall.args[1]?.signal, controller.signal);
      assert.equal(request.firstCall.args[1]?.maxRetries, 0);
      sinon.assert.notCalled(create);
      sinon.assert.calledOnce(stream.abort);
    });
  }

  it('propagates cancellation and cleans up an interrupted summary stream', async () => {
    const { service, client } = createService();
    const controller = new AbortController();
    const cancelled = new DOMException('Cancelled', 'AbortError');
    const stream = {
      finalMessage: () => new Promise<never>((_resolve, reject) => {
        controller.signal.addEventListener('abort', () => reject(cancelled), { once: true });
      }),
      abort: sandbox.stub(),
    };

    sandbox.stub(client.messages, 'stream').returns(stream as never);
    const model = anthropicModelInfo.find(item => item.id === 'anthropic/claude-haiku-4-5')!;
    const pending = service.summarizeContext([], model, 'Summary instructions', 64_000, controller.signal);

    controller.abort();

    await assert.rejects(pending, error => error === cancelled);
    sinon.assert.calledOnce(stream.abort);
  });
});
