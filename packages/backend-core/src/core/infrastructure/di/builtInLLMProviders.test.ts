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

describe('built-in language model registration', () => {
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
