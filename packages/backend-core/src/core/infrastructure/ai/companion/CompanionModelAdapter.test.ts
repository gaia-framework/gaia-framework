import 'reflect-metadata';
import assert from 'node:assert/strict';
import { ConfigService } from '@gaia-framework/config';
import sinon from 'sinon';
import type { CompanionQuestion } from '../../../domain/ports/speech/CompanionModel.js';
import { LLMProviderRegistryImpl } from '../llm/LLMProviderRegistryImpl.js';
import { OpenAILLMProvider } from '../llm/providers/openai/OpenAILLMProvider.js';
import { CompanionModelAdapter } from './CompanionModelAdapter.js';

describe('Companion model selection', () => {
  const sandbox = sinon.createSandbox();
  afterEach(() => sandbox.restore());

  const questions: CompanionQuestion[] = [{
    name: 'gesture', type: 'choice', instructions: 'Choose a gesture.',
    choices: [{ value: 'rest', description: 'Stay still.' }, { value: 'nod', description: 'Nod.' }],
  }];
  const input = JSON.stringify({ dialogue: [{ speaker: 'user', text: '¡Hola!' }] });

  function fixture(model = 'openai/gpt-6-luna') {
    const fetch = sandbox.stub(globalThis, 'fetch').rejects(new Error('Unexpected network request'));
    const config = sandbox.createStubInstance(ConfigService);
    config.getString.withArgs('voiceMedia.companionModel').returns(model);
    config.getOptionalString.withArgs('ai.llm.providers.openai.apiKey').returns('synthetic');
    config.getOptionalBoolean.withArgs('ai.llm.providers.openai.enabled').returns(true);
    const registry = sandbox.createStubInstance(LLMProviderRegistryImpl);
    const adapter = new CompanionModelAdapter(config, registry);
    const signal = new AbortController().signal;
    return { choose: () => adapter.choose(input, questions, 'owner', signal), fetch, config, registry, signal };
  }

  it('uses a single Decisions request for Luna with no tools, identity, or browser key', async () => {
    const { choose, fetch, registry } = fixture();
    fetch.resolves(Response.json({ answers: [{ name: 'gesture', type: 'choice', choice: 'nod' }] }));
    assert.deepEqual(await choose(), { gesture: 'nod' });
    sinon.assert.calledOnce(fetch);
    const [url, init] = fetch.firstCall.args;
    assert.equal(new URL(String(url)).pathname.split('/').at(-1), 'decisions');
    assert.deepEqual(JSON.parse(String(init?.body)), { model: 'gpt-6-luna', input, questions });
    sinon.assert.notCalled(registry.getLlmProviderForModel);
  });

  it('never silently changes providers for a disabled, unconfigured or refusing Luna', async () => {
    const { choose, fetch, config, registry } = fixture();
    config.getOptionalBoolean.withArgs('ai.llm.providers.openai.enabled').returns(false);
    assert.equal(await choose(), undefined);
    config.getOptionalBoolean.withArgs('ai.llm.providers.openai.enabled').returns(true);
    config.getOptionalString.withArgs('ai.llm.providers.openai.apiKey').returns('');
    assert.equal(await choose(), undefined);
    sinon.assert.notCalled(fetch);
    config.getOptionalString.withArgs('ai.llm.providers.openai.apiKey').returns('synthetic');
    for (const answers of [[], [{ name: 'gesture', type: 'refusal' }]]) {
      fetch.resolves(Response.json({ answers }));
      assert.equal(await choose(), undefined);
    }
    fetch.resolves(Response.json({ error: { message: 'unavailable' } }, { status: 503 }));
    await assert.rejects(choose());
    sinon.assert.callCount(fetch, 3);
    sinon.assert.notCalled(registry.getLlmProviderForModel);
  });

  it('withholds dialogue unless the selected model explicitly supports both required capabilities', async () => {
    const model = 'local/voice-direction';
    const { choose, fetch, registry } = fixture(model);
    const provider = sandbox.createStubInstance(OpenAILLMProvider);
    registry.getLlmProviderForModel.resolves(provider);
    for (const [toolFree, structured] of [[false, false], [true, false], [false, true]]) {
      provider.supportsToolFreeCompletion.withArgs(model).returns(toolFree);
      provider.supportsStructuredOutput.withArgs(model).returns(structured);
      assert.equal(await choose(), undefined);
    }
    registry.getLlmProviderForModel.resolves(Object.assign(provider, {
      supportsToolFreeCompletion: undefined, supportsStructuredOutput: undefined,
    }));
    assert.equal(await choose(), undefined);
    sinon.assert.notCalled(provider.getResponse);
    sinon.assert.notCalled(fetch);
  });

  it('uses only final text from configured models and rejects mixed tool or media responses', async () => {
    const { choose, registry } = fixture('local/voice-direction');
    const provider = sandbox.createStubInstance(OpenAILLMProvider);
    provider.supportsToolFreeCompletion.withArgs('local/voice-direction').returns(true);
    provider.supportsStructuredOutput.withArgs('local/voice-direction').returns(true);
    registry.getLlmProviderForModel.resolves(provider);
    const reasoning = { type: 'reasoning_text', text: '{"gesture":"rest"}' } as const;
    const answer = { type: 'text', text: '{"gesture":"nod"}' } as const;
    provider.getResponse.resolves({ role: 'assistant', content: [reasoning, answer] });
    assert.deepEqual(await choose(), { gesture: 'nod' });
    provider.getResponse.resolves({ role: 'assistant', content: [reasoning] });
    assert.equal(await choose(), undefined);
    provider.getResponse.resolves({ role: 'assistant', content: [answer, { type: 'image', mediaId: 'sample' }] });
    assert.equal(await choose(), undefined);
    provider.getResponse.resolves({ role: 'assistant', content: [answer, {
      type: 'tool_invocation', toolInvocationId: 'invocation', toolId: 'tool', functionName: 'example', status: 'started',
    }] });
    assert.equal(await choose(), undefined);
  });

  it('routes YAML overrides through the GAIA registry with a closed schema, no tools, and the caller signal', async () => {
    const { choose, fetch, registry, signal } = fixture('azure/voice-direction');
    const provider = sandbox.createStubInstance(OpenAILLMProvider);
    provider.supportsToolFreeCompletion.withArgs('azure/voice-direction').returns(true);
    provider.supportsStructuredOutput.withArgs('azure/voice-direction').returns(true);
    registry.getLlmProviderForModel.resolves(provider);
    provider.getResponse.resolves({ role: 'assistant', content: [{ type: 'text', text: '{"gesture":"nod"}' }] });
    assert.deepEqual(await choose(), { gesture: 'nod' });
    sinon.assert.calledOnceWithExactly(registry.getLlmProviderForModel, 'azure/voice-direction');
    sinon.assert.calledOnce(provider.getResponse);
    const [request] = provider.getResponse.firstCall.args;
    assert.equal(request.model, 'azure/voice-direction');
    assert.equal(request.userId, 'owner');
    assert.equal(request.abortSignal, signal);
    assert.equal(request.requireCompleteOutput, true);
    assert.deepEqual(request.tools, []);
    assert.deepEqual(request.messages, [{ role: 'user', content: [{ type: 'text', text: input }] }]);
    assert.deepEqual(request.outputSchema?.schema, {
      type: 'object', required: ['gesture'], additionalProperties: false,
      properties: { gesture: { type: 'string', enum: ['rest', 'nod'] } },
    });
    sinon.assert.notCalled(fetch);
  });
});
