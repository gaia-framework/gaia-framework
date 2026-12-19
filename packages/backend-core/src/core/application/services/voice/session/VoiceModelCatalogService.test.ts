import assert from 'node:assert/strict';
import { expect } from 'chai';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { SpeechProviderFactory } from '../../../../domain/factories/speech/SpeechProviderFactory.js';
import { AzureLiveProvider } from '../../../../infrastructure/ai/llm/providers/azure/live/AzureLiveProvider.js';
import { AzureRealtimeProvider } from '../../../../infrastructure/ai/llm/providers/azure/realtime/AzureRealtimeProvider.js';
import { FamiliarLiveProvider } from '../../../../infrastructure/ai/llm/providers/familiar/live/FamiliarLiveProvider.js';
import { MetaLiveProvider } from '../../../../infrastructure/ai/llm/providers/meta/live/MetaLiveProvider.js';
import { OPENAI_LIVE_MODELS } from '../../../../infrastructure/ai/llm/providers/openai/live/OpenAILiveConfig.js';
import { OpenAILiveMediaProvider } from '../../../../infrastructure/ai/llm/providers/openai/live/OpenAILiveMediaProvider.js';
import { OpenAILiveProvider } from '../../../../infrastructure/ai/llm/providers/openai/live/OpenAILiveProvider.js';
import { OpenAIRealtimeProvider } from '../../../../infrastructure/ai/llm/providers/openai/realtime/OpenAIRealtimeProvider.js';
import { VoiceMediaWorkerDirectory } from '../../../../infrastructure/services/voice/media/VoiceMediaWorkerDirectory.js';
import { VoiceModelCatalogService } from './VoiceModelCatalogService.js';

describe('VoiceModelCatalogService supported OpenAI models', () => {
  it('defaults new OpenAI Live calls to 1.2 and resolves an explicit 1.1 without changing its voice', () => {
    const config = sinon.createStubInstance(ConfigService);
    config.getOptionalBoolean.withArgs('ai.speech.live.enabled').returns(true);
    config.getOptionalString.withArgs('ai.llm.providers.openai.apiKey').returns('test');
    const workers = new VoiceMediaWorkerDirectory();
    const available = sinon.stub(workers, 'available').get(() => true);

    try {
      const factory = new SpeechProviderFactory([], [], [], [], []);
      const providers = OPENAI_LIVE_MODELS.map(model => new OpenAILiveMediaProvider(config, workers, model));
      const catalog = new VoiceModelCatalogService(factory, providers);

      expect(catalog.list().map(({ id, isDefault }) => [id, isDefault])).to.deep.equal([
        ['openai:gpt-live-1.2', true],
        ['openai:gpt-live-1.1', false],
      ]);
      const saved = catalog.resolveLive('openai:gpt-live-1.1', 'cedar');
      expect(saved.model.providerModel).to.equal('gpt-live-1.1');
      expect(saved.voice).to.equal('cedar');
    } finally {
      available.restore();
    }
  });

  it('lists GPT-Live-1.1 and resolves its provider model and voice', () => {
    const sandbox = sinon.createSandbox();
    try {
      const config = sandbox.createStubInstance(ConfigService);
      const openai = Object.create(OpenAIRealtimeProvider.prototype) as OpenAIRealtimeProvider;
      const azure = Object.create(AzureRealtimeProvider.prototype) as AzureRealtimeProvider;
      for (const [provider, id] of [[openai, 'openai'], [azure, 'azure']] as const) {
        Reflect.set(provider, 'id', id);
        Reflect.set(provider, 'DEFAULT_VOICE', 'marin');
        Reflect.set(provider, 'configService', config);
      }
      const factory = new SpeechProviderFactory([], [], [], [openai, azure], []);
      const live = new OpenAILiveProvider(config);
      const catalog = new VoiceModelCatalogService(factory, [live]);

      config.getOptional.withArgs('voiceMedia.delegationMode').returns('responses');
      const models = catalog.list();
      expect(models.map(model => model.defaultDelegationMode)).to.deep.equal([undefined, undefined, 'responses']);
      expect(models[2].capabilities.delegationModes).to.deep.equal(['client', 'responses']);
      expect(models.map(model => model.id)).to.deep.equal([
        'azure:gpt-realtime-2.1', 'openai:gpt-realtime-2.1', 'openai:gpt-live-1.1',
      ]);
      expect(models.map(model => model.websocketRoute)).to.deep.equal(['/realtime', '/realtime', '/live']);
      expect(models.map(model => model.capabilities.delegatedWork)).to.deep.equal([false, false, true]);
      expect(models[0].availability.configured).to.equal(false);
      config.getOptional.withArgs('ai.llm.providers.azure.endpoints.realtimeWss').returns({
        endpoint: 'https://example.openai.azure.com/', endpointKey: 'private-key', deployment: 'private-deployment',
      });
      const [configuredAzure] = catalog.list();
      expect(configuredAzure.availability.configured).to.equal(true);
      expect(configuredAzure.providerModel).to.equal('gpt-realtime-2.1');
      assert.doesNotMatch(JSON.stringify(configuredAzure), /private-|example\.openai/);
      expect(models[2].availability.configured).to.equal(false);
      expect(() => catalog.resolveLive(models[2].id)).to.throw('unavailable');

      config.getOptionalBoolean.withArgs('ai.speech.live.enabled').returns(true);
      config.getOptionalString.withArgs('ai.llm.providers.openai.apiKey').returns('test');

      const id = 'openai:gpt-live-1.1';
      const selected = catalog.resolveLive(id, 'compas');

      expect(selected.model.providerModel).to.equal('gpt-live-1.1');
      expect(selected.voice).to.equal('compas');
      expect(selected.model.voices).to.deep.include({ id: 'compas', displayName: 'Compás' });
      expect(catalog.resolveLive(id).voice).to.equal('marin');
      expect(() => catalog.resolveLive(id, 'unknown')).to.throw('voice is unavailable');

      assert.throws(() => catalog.resolveLive('openai:gpt-live-1'), { code: 'voice_model_unavailable' });
      const retired = {
        model: 'gpt-live-1', voice: 'marin', instructions: '', history: [], signal: new AbortController().signal,
      };
      expect(() => live.connect(retired, () => {})).to.throw('model is unavailable');
      sinon.assert.notCalled(config.getString);
      expect(() => catalog.resolveLive('openai:gpt-live-unknown')).to.throw('model is unavailable');
    } finally {
      sandbox.restore();
    }
  });
});

describe('VoiceModelCatalogService Familiar models', () => {
  it('requires opt-in and selects Familiar independently of GPT Live', () => {
    const config = sinon.createStubInstance(ConfigService);
    const workers = new VoiceMediaWorkerDirectory();
    const available = sinon.stub(workers, 'available').get(() => true);

    try {
      const familiar = new FamiliarLiveProvider(config, workers);
      const gptLive = new OpenAILiveProvider(config);
      const factory = new SpeechProviderFactory([], [], [], [], []);
      const catalog = new VoiceModelCatalogService(factory, [gptLive, familiar]);

      const id = 'familiar:familiar-1';
      config.getOptionalString.withArgs('ai.speech.live.familiar.apiKey').returns('test-key');
      expect(() => catalog.resolveLive(id)).to.throw('model is unavailable');

      config.getOptionalBoolean.withArgs('ai.speech.live.familiar.enabled').returns(true);
      const selected = catalog.resolveLive(id);

      expect(selected.provider).to.equal(familiar);
      expect(selected.voice).to.equal('leo');
      expect(selected.model.capabilities).to.include({ delegatedWork: false, textContext: false });
      expect(() => catalog.resolveLive(id, 'marin')).to.throw('voice is unavailable');
      expect(() => catalog.resolveLive('openai:gpt-live-1.1')).to.throw('model is unavailable');
    } finally {
      available.restore();
    }
  });
});

describe('Meta Muse Realtime Voice admission', () => {
  const id = 'meta:muse-realtime-voice-1.0';

  it('requires a ready worker, explicit voice opt-in and a key independently of Meta chat', () => {
    const config = sinon.createStubInstance(ConfigService);
    const workers = new VoiceMediaWorkerDirectory();
    const provider = new MetaLiveProvider(config, workers);
    const catalog = new VoiceModelCatalogService(new SpeechProviderFactory([], [], [], [], []), [provider]);
    const unavailable = () => assert.throws(() => catalog.resolveLive(id), { code: 'voice_model_unavailable' });

    const key = config.getOptionalString.withArgs('ai.llm.providers.meta.apiKey').returns('private-key');
    workers.configure(['ws://example.invalid'], 'private-secret');
    unavailable();

    config.getOptionalBoolean.withArgs('ai.speech.live.meta.enabled').returns(true);
    key.returns('  ');
    unavailable();

    key.returns('private-key');
    const { model, voice } = catalog.resolveLive(id);
    assert.equal(voice, 'jade');
    assert.equal(model.websocketRoute, '/live');
    assert.equal(model.defaultDelegationMode, 'client');
    assert.deepEqual(model.capabilities.delegationModes, ['client', 'responses']);
    assert.equal(model.capabilities.continuousVideo, false);
    assert.equal(model.capabilities.textContext, true);
    assert.equal(model.capabilities.assistantRecording, false);
    assert.equal(model.voices.length, 289);
    assert.equal(new Set(model.voices.map(entry => entry.id)).size, model.voices.length);
    assert.equal(catalog.resolveLive(id, 'sunshine').voice, 'sunshine');
    assert.throws(() => catalog.resolveLive(id, 'unknown'), { code: 'voice_invalid_voice' });
    assert.doesNotMatch(JSON.stringify(model), /private-|example\.invalid/);

    workers.clear();
    unavailable();
    assert.throws(() => provider.connect({
      model: model.providerModel, voice, instructions: '', history: [], signal: new AbortController().signal,
    }, () => undefined), /unavailable/);
  });

  it('respects hosted model selection, transport preferences and recording policy', () => {
    const config = sinon.createStubInstance(ConfigService);
    config.getOptional.withArgs('voiceMedia.delegationMode').returns('responses');
    config.getOptionalString.withArgs('ai.speech.live.clientTransport').returns('webrtc');
    config.getOptionalBoolean.withArgs('ai.speech.live.websocketFallbackEnabled').returns(false);
    config.getOptionalBoolean.withArgs('ai.speech.live.fullCallRecordingEnabled').returns(true);

    const provider = new MetaLiveProvider(config, new VoiceMediaWorkerDirectory());
    assert.equal(provider.responsesModel(), 'muse-ember-1.1');
    assert.equal(provider.model().capabilities.fullCallRecording, false);

    config.getOptionalString.withArgs('ai.speech.live.meta.responsesModel').returns('muse-spark-1.3');
    config.getOptionalBoolean.withArgs('objectStorage.enabled').returns(true);
    const model = provider.model();
    assert.equal(provider.responsesModel(), 'muse-spark-1.3');
    assert.equal(model.defaultDelegationMode, 'responses');
    assert.equal(model.appTransports?.preferred, 'webrtc');
    assert.equal(model.appTransports?.websocketFallbackEnabled, false);
    assert.equal(model.capabilities.assistantRecording, true);
    assert.equal(model.capabilities.alignedAssistantRecording, true);
    assert.equal(model.capabilities.fullCallRecording, true);
  });
});

describe('Azure GPT-Live admission', () => {
  it('keeps the deployment private and selects the Azure worker independently of the OpenAI API key', () => {
    const sandbox = sinon.createSandbox();
    const config = sandbox.createStubInstance(ConfigService);
    const workers = new VoiceMediaWorkerDirectory();
    const available = sandbox.stub(workers, 'available').get(() => true);
    try {
      const azure = new AzureLiveProvider(config, workers);
      const openai = new OpenAILiveProvider(config);
      const factory = new SpeechProviderFactory([], [], [], [], []);
      const catalog = new VoiceModelCatalogService(factory, [openai, azure]);
      const id = 'azure:gpt-live-1.1';
      const denied = () => assert.throws(() => catalog.resolveLive(id), { code: 'voice_model_unavailable' });
      config.getOptionalBoolean.withArgs('ai.speech.live.enabled').returns(true);
      config.getOptionalString.withArgs('ai.speech.live.azure.apiKey').returns('private-key');
      config.getOptionalString.withArgs('ai.speech.live.azure.deployment').returns('private-deployment');
      const endpoint = config.getOptionalString.withArgs('ai.speech.live.azure.endpoint');
      for (const url of ['', 'http://example.openai.azure.com', 'https://example.openai.azure.com.other.invalid',
        'https://example.openai.azure.com/openai/realtime', 'https://user@example.openai.azure.com']) {
        endpoint.returns(url);
        denied();
      }
      endpoint.returns('https://example.openai.azure.com/');
      config.getOptionalBoolean.withArgs('objectStorage.enabled').returns(true);
      const { model, voice, provider } = catalog.resolveLive(id);
      assert.equal(provider, azure);
      assert.deepEqual(model.capabilities.delegationModes, ['client', 'responses']);
      assert.equal(model.capabilities.assistantRecording, true);
      assert.equal(model.capabilities.alignedAssistantRecording, false);
      assert.equal(model.capabilities.fullCallRecording, false);
      assert.equal(model.providerModel, 'gpt-live-1.1');
      assert.equal(model.websocketRoute, '/live');
      assert.equal(voice, 'marin');
      assert.doesNotMatch(JSON.stringify(catalog.list()), /private-|example\.openai/);
      assert.throws(() => catalog.resolveLive('openai:gpt-live-1.1'));
      config.getOptionalString.withArgs('ai.llm.providers.openai.apiKey').returns('private-openai');
      assert.equal(catalog.resolveLive('openai:gpt-live-1.1').provider, openai);
      assert.throws(() => azure.connect({
        model: model.providerModel, voice, instructions: '', history: [], signal: new AbortController().signal
      }, () => undefined));
      available.get(() => false);
      denied();
      available.get(() => true);
      config.getOptionalBoolean.withArgs('voiceMedia.primaryWebSocketRollback').returns(true);
      denied();
    } finally {
      sandbox.restore();
    }
  });
});
