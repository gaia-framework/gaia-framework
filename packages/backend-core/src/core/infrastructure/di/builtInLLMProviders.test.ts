import 'reflect-metadata';
import assert from 'node:assert/strict';
import { Container } from 'inversify';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import type { LLMProvider } from '../../domain/ports/ai/llm/LLMProvider.js';
import { LLMProviderRegistryImpl } from '../ai/llm/LLMProviderRegistryImpl.js';
import { hasToolCoordinator } from '../../domain/services/runs/RunToolApprovalProviderCapability.js';
import { registerBuiltInLLMProviders } from './builtInLLMProviders.js';
import CoreTypes from './types.js';
import { GoogleAIService } from '../ai/llm/providers/google/GoogleAIService.js';

describe('built-in language model registration', () => {
  for (const google of [false, true]) for (const vertex of [false, true]) {
    it(`isolates Gemini registration, selectors and catalogs with google=${google}, vertex=${vertex}`, async () => {
      const config = sinon.createStubInstance(ConfigService);
      const container = new Container();
      const identifiers: string[] = [];

      for (const identifier of [CoreTypes.ToolExecutor, CoreTypes.LoggerService, CoreTypes.GeminiChatMessageTransformer,
        CoreTypes.GeminiChatMessageMapper, CoreTypes.ToolInvocationService, CoreTypes.RunApprovalService]) {
        container.bind(identifier).toConstantValue({});
      }

      config.getOptionalString.withArgs('ai.llm.providers.google.apiKey').returns('fixture');
      config.getOptionalString.withArgs('ai.vertex.project').returns('fixture-project');
      config.getOptionalString.withArgs('ai.vertex.location').returns('global');

      for (const [id, enabled] of [['google', google], ['vertex', vertex]] as const) {
        config.getOptionalBoolean.withArgs(`ai.llm.providers.${id}.enabled`).returns(enabled);
        config.getBoolean.withArgs(`ai.llm.providers.${id}.enabled`).returns(enabled);
        if (!enabled) continue;

        identifiers.push(id);
        container.bind(id === 'google' ? CoreTypes.GoogleAIService : CoreTypes.VertexAIService)
          .toConstantValue(new GoogleAIService({} as never, {} as never, config, undefined, id));
      }

      registerBuiltInLLMProviders(container, config);
      const providers = container.getAll<LLMProvider>(CoreTypes.LLMProvider);
      const registry = new LLMProviderRegistryImpl(() => providers);

      assert.deepEqual(providers.map(p => p.id), identifiers);

      const model = 'gemini-3.7-flash';

      for (const [id, enabled] of [['google', google], ['vertex', vertex]] as const) {
        const lookup = registry.getLlmProviderForModel(`${id}/${model}`);
        if (!enabled) {
          await assert.rejects(lookup);
          continue;
        }

        const provider = await lookup;

        assert.equal(provider.id, id);
        assert.equal(hasToolCoordinator(provider), true);
        assert.equal(await provider.isValidModel(model), id === 'google');

        const catalog = await provider.getModels();

        assert(catalog.every(item => item.id.startsWith(id + '/')));

        const profile = catalog.find(item => item.providerModel === model);

        assert.ok(profile);
        assert.ok(profile.inputModalities?.includes('video'));
        assert.equal(profile.supportsAgenticVideo === true, id === 'vertex');
      }

      // The public registry has always required a provider prefix.
      await assert.rejects(registry.getLlmProviderForModel(model));
    });
  }
  it('leaves omitted and explicitly disabled adapters unbound', () => {
    const config = sinon.createStubInstance(ConfigService);
    config.getOptionalBoolean.withArgs('ai.llm.providers.openai.enabled').returns(false);
    const container = new Container();

    registerBuiltInLLMProviders(container, config);

    assert.deepEqual(container.getAll(CoreTypes.LLMProvider), []);
    sinon.assert.notCalled(config.getString);
  });

  it('resolves only the selected provider and keeps it a singleton', () => {
    const config = sinon.createStubInstance(ConfigService);
    config.getOptionalBoolean.withArgs('ai.llm.providers.ollama.enabled').returns(true);
    const container = new Container();
    container.bind(CoreTypes.ConfigService).toConstantValue(config);
    container.bind(CoreTypes.OllamaService).toConstantValue({});
    container.bind(CoreTypes.LocalLLMChatProviderService).toConstantValue({});

    registerBuiltInLLMProviders(container, config);

    const providers = container.getAll<LLMProvider>(CoreTypes.LLMProvider);
    assert.deepEqual(providers.map(provider => provider.id), ['ollama']);
    assert.equal(container.get(CoreTypes.LLMProvider), providers[0]);
  });

  it('registers Z.ai independently and resolves only its qualified model', async () => {
    const config = sinon.createStubInstance(ConfigService);
    config.getOptionalBoolean.withArgs('ai.llm.providers.zai.enabled').returns(true);
    const container = new Container();
    container.bind(CoreTypes.ZaiService).toConstantValue({ getModels: async () => [{ id: 'zai/glm-5.4' }] });
    container.bind(CoreTypes.LocalLLMChatProviderService).toConstantValue({});
    registerBuiltInLLMProviders(container, config);
    const providers = container.getAll<LLMProvider>(CoreTypes.LLMProvider);
    assert.deepEqual(providers.map(provider => provider.id), ['zai']);
    const registry = new LLMProviderRegistryImpl(() => providers);
    assert.equal(await registry.getLlmProviderForModel('zai/glm-5.4'), providers[0]);
    assert.equal(await providers[0].isValidModel('glm-5.4'), false);
  });

  it('registers OpenCode independently and routes catalog-qualified model IDs', async () => {
    const config = sinon.createStubInstance(ConfigService);
    config.getOptionalBoolean.withArgs('ai.llm.providers.opencode.enabled').returns(true);
    const model = 'opencode/vendor/model-v2';
    const getModelInfo = sinon.stub().withArgs(model).resolves({ providerModel: 'model-v2' });
    const container = new Container();
    container.bind(CoreTypes.OpenCodeCatalog).toConstantValue({ getModelInfo });
    container.bind(CoreTypes.OpenCodeService).toConstantValue({});
    container.bind(CoreTypes.LocalLLMChatProviderService).toConstantValue({});
    registerBuiltInLLMProviders(container, config);
    const providers = container.getAll<LLMProvider>(CoreTypes.LLMProvider);
    assert.deepEqual(providers.map(provider => provider.id), ['opencode']);
    const registry = new LLMProviderRegistryImpl(() => providers);
    assert.equal(await registry.getLlmProviderForModel(model), providers[0]);
    sinon.assert.calledOnceWithExactly(getModelInfo, model);
  });

  for (const id of ['abliteration', 'silkcompute']) it(`registers ${id} independently with the shared tool approval coordinator`, () => {
    const config = sinon.createStubInstance(ConfigService);
    config.getOptionalBoolean.withArgs(`ai.llm.providers.${id}.enabled`).returns(true);
    const container = new Container();
    container.bind(CoreTypes.ConfigService).toConstantValue(config);

    for (const dependency of [CoreTypes.OpenAIResponsesApiService, CoreTypes.ResponsesApiStreamService,
      CoreTypes.OpenAIResponsesApiMessageMapper, CoreTypes.ChatMessageTransformer]) {
      container.bind(dependency).toConstantValue({});
    }

    registerBuiltInLLMProviders(container, config);
    const providers = container.getAll<LLMProvider>(CoreTypes.LLMProvider);
    assert.deepEqual(providers.map(provider => provider.id), [id]);
    assert.equal(hasToolCoordinator(providers[0]), true);
  });

  it('routes the same upstream tag to independently enabled local and cloud services', async () => {
    const config = sinon.createStubInstance(ConfigService);
    const container = new Container();
    container.bind(CoreTypes.ConfigService).toConstantValue(config);
    container.bind(CoreTypes.LocalLLMChatProviderService).toConstantValue({});
    const local = sinon.stub().resolves(true);
    const cloud = sinon.stub().resolves(true);
    for (const provider of ['ollama', 'ollama-cloud']) {
      config.getOptionalBoolean.withArgs(`ai.llm.providers.${provider}.enabled`).returns(true);
      config.getBoolean.withArgs(`ai.llm.providers.${provider}.enabled`).returns(true);
    }
    container.bind(CoreTypes.OllamaService).toConstantValue({ isValidModel: local });
    container.bind(CoreTypes.OllamaCloudService).toConstantValue({ isValidModel: cloud });
    registerBuiltInLLMProviders(container, config);
    const registry = new LLMProviderRegistryImpl(() => container.getAll<LLMProvider>(CoreTypes.LLMProvider));

    assert.equal((await registry.getLlmProviderForModel('ollama/shared')).id, 'ollama');
    sinon.assert.notCalled(cloud);
    const cloudProvider = await registry.getLlmProviderForModel('ollama-cloud/shared');
    assert.equal(cloudProvider.id, 'ollama-cloud');
    assert.equal(hasToolCoordinator(cloudProvider), true);
    sinon.assert.calledOnceWithExactly(local, 'ollama/shared');
    sinon.assert.calledOnceWithExactly(cloud, 'ollama-cloud/shared');
  });
});
