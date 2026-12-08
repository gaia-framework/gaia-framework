import 'reflect-metadata';
import assert from 'node:assert/strict';
import sinon from 'sinon';
import { Container } from 'inversify';
import { ConfigService } from '@gaia-framework/config';
import type { LLMProvider } from '../../../../../domain/ports/ai/llm/LLMProvider.js';
import { hasToolCoordinator } from '../../../../../domain/services/runs/RunToolApprovalProviderCapability.js';
import { registerBuiltInLLMProviders } from '../../../../di/builtInLLMProviders.js';
import CoreTypes from '../../../../di/types.js';
import { parseRequestyCatalog, RequestyCatalog } from './RequestyCatalog.js';
import { RequestyLLMProvider } from './RequestyLLMProvider.js';
import { portableRequest, portableStream } from '../compatible/PortableResponses.js';
import type { Responses } from 'openai/resources/responses/responses.js';

const route = {
  id: 'bedrock/ergo-1.0@us-east-2',
  api: 'chat',
  supports_output_text: true,
  supports_tool_calling: true,
  supports_reasoning: true,
  reasoning: { supported_efforts: ['low', 'future-setting'] },
  context_window: 8192,
  max_output_tokens: 0,
};

describe('Requesty Responses provider', () => {
  afterEach(() => sinon.restore());

  it('registers independently of OpenAI and participates in GAIA tool approvals', () => {
    const config = sinon.createStubInstance(ConfigService);
    config.getOptionalBoolean.withArgs('ai.llm.providers.requesty.enabled').returns(true);

    const container = new Container();
    container.bind(CoreTypes.ConfigService).toConstantValue(config);

    for (const dependency of [
      CoreTypes.OpenAIResponsesApiService,
      CoreTypes.ResponsesApiStreamService,
      CoreTypes.OpenAIResponsesApiMessageMapper,
      CoreTypes.ChatMessageTransformer,
    ]) {
      container.bind(dependency).toConstantValue({});
    }

    registerBuiltInLLMProviders(container, config);
    const providers = container.getAll<LLMProvider>(CoreTypes.LLMProvider);

    assert.deepEqual(providers.map(provider => provider.id), ['requesty']);
    assert.equal(hasToolCoordinator(providers[0]), true);
  });

  it('sends stateless Responses requests with only local function tools', () => {
    const fn = { type: 'function' as const, name: 'lookup', parameters: null, strict: false };
    const request = { model: route.id, input: 'Hello', tool_choice: 'auto' as const, store: true };

    const outgoing = portableRequest({ ...request, tools: [{ type: 'web_search' }, fn] });

    assert.deepEqual(outgoing.tools, [fn]);
    assert.equal(outgoing.store, false);
    assert.equal(outgoing.model, route.id);
    assert.equal(portableRequest(request).tool_choice, undefined);
  });

  it('requires a successful terminal event on streams', async () => {
    async function* interrupted(): AsyncGenerator<Responses.ResponseStreamEvent> {}

    async function* failed(): AsyncGenerator<Responses.ResponseStreamEvent> {
      yield {
        type: 'error',
        code: 'server_error',
        message: 'Upstream failed',
        param: null,
        sequence_number: 1,
      };
    }

    await assert.rejects(portableStream(interrupted()).next(), { code: 'llm_response_incomplete' });
    await assert.rejects(portableStream(failed()).next(), { code: 'provider_unavailable' });
  });

  it('intersects verified and operator-tested routes with the live catalogs, preserving exact IDs', () => {
    const extra = 'azure/vendor/custom@eu';

    const models = parseRequestyCatalog([
      { data: [route, {}, { ...route, id: extra }, { ...route, id: 'other/chat' }] },
      {
        data: [
          route,
          { ...route, id: 'ergo-1.0' },
          { ...route, id: 'gpt-6.2-sol', supports_output_text: false },
        ],
      },
    ], [extra, 'missing/route']);

    assert.deepEqual(models.map(m => m.id), ['requesty/' + route.id, 'requesty/' + extra, 'requesty/ergo-1.0']);
    assert.equal(models[0].providerModel, route.id);
    assert.equal(models[0].supportsTools, true);
    assert.deepEqual(models[0].supportedReasoningEfforts, ['low']);
    assert.equal(models[0].maxContextLength, 8192);
    assert.equal(models[0].maxOutputTokens, undefined);
  });

  it('coalesces authenticated discovery and honors access revocation on refresh', async () => {
    const clock = sinon.stub(Date, 'now').returns(0);
    const fetch = sinon.stub(globalThis, 'fetch').callsFake(async () => Response.json({ data: [route] }));
    const catalog = new RequestyCatalog('https://example.org/v1', 'test-key', []);

    const [one, two] = await Promise.all([catalog.list(), catalog.list()]);

    assert.equal(one, two);
    assert.equal(await catalog.list(), one);
    assert.deepEqual(fetch.getCalls().map(call => call.args[0]), [
      'https://example.org/v1/models',
      'https://example.org/v1/models/managed',
    ]);

    for (const call of fetch.getCalls()) {
      assert.equal(new Headers(call.args[1]?.headers).get('authorization'), 'Bearer test-key');
      assert.equal(call.args[1]?.redirect, 'error');
    }

    clock.returns(300_001);
    fetch.callsFake(async () => new Response(null, { status: 403 }));
    await assert.rejects(catalog.list(), { code: 'provider_access_denied' });

    fetch.callsFake(async () => Response.json({ data: [] }));
    assert.deepEqual(await catalog.list(), []);
  });

  it('sends no requests when disabled or missing credentials', async () => {
    const fetch = sinon.stub(globalThis, 'fetch');
    const config = sinon.createStubInstance(ConfigService);
    config.getOptionalString.withArgs('ai.llm.providers.requesty.apiKey').returns('test-key');

    for (const enabled of [false, true]) {
      config.getOptionalBoolean.returns(enabled);

      if (enabled) {
        config.getOptionalString.withArgs('ai.llm.providers.requesty.apiKey').returns('');
      }

      const provider = new RequestyLLMProvider(config, null!, null!, null!, null!);

      assert.deepEqual(await provider.getModels(), []);
    }

    sinon.assert.notCalled(fetch);
  });

  it('rejects an unlisted model or incompatible image before inference', async () => {
    const config = sinon.createStubInstance(ConfigService);
    config.getOptionalBoolean.returns(true);
    config.getOptionalString.withArgs('ai.llm.providers.requesty.apiKey').returns('test-key');
    const fetch = sinon.stub(globalThis, 'fetch').callsFake(async () => Response.json({ data: [route] }));
    const provider = new RequestyLLMProvider(config, null!, null!, null!, null!);

    await assert.rejects(
      provider.getResponse({ model: 'requesty/unknown', userId: 'test', messages: [] }),
      { code: 'provider_model_unavailable' },
    );

    await assert.rejects(provider.getResponse({
      model: 'requesty/' + route.id,
      userId: 'test',
      messages: [{ role: 'user', content: [{ type: 'image', url: 'data:image/png;base64,AAAA' }] }],
    }), { code: 'unsupported_media_input' });

    assert.equal(fetch.callCount, 2);
  });
});
