import 'reflect-metadata';
import assert from 'node:assert/strict';
import { Container } from 'inversify';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import type { LLMProvider } from '../../domain/ports/ai/llm/LLMProvider.js';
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
});
