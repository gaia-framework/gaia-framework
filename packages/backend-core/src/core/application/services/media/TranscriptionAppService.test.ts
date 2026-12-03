import { expect } from 'chai';
import sinon from 'sinon';
import { TranscriptionAppService } from './TranscriptionAppService.js';
import { LiveTranscriptionAppService } from './LiveTranscriptionAppService.js';
import { SpeechProviderFactory } from '../../../domain/factories/speech/SpeechProviderFactory.js';
import { ConfigService } from '@gaia-framework/config';
import { OpenAILiveTranscriptionProvider } from '../../../infrastructure/ai/speech/stt/OpenAILiveTranscriptionProvider.js';
import OpenAISpeechToTextProvider from '../../../infrastructure/ai/speech/stt/OpenAISpeechToTextProvider.js';
import { WinstonLoggerService } from '../../../infrastructure/services/logging/WinstonLoggerService.js';
import { LiveTranscriptionSession } from '../../../domain/ports/speech/LiveTranscriptionProvider.js';
import { LiveTranscriptionEvent } from '../../../domain/models/speech/Transcription.js';
import { GoogleLiveTranscriptionProvider } from '../../../infrastructure/ai/speech/stt/GoogleLiveTranscriptionProvider.js';

describe('Transcription application boundaries', () => {
  const sandbox = sinon.createSandbox();
  afterEach(() => sandbox.restore());
  it('merges provider-owned capabilities and keeps unconfigured providers distinct from access', () => {
    const config = sandbox.createStubInstance(ConfigService);
    config.getOptionalString.withArgs('ai.llm.providers.openai.apiKey').returns('test-key');
    const file = new OpenAISpeechToTextProvider(sandbox.createStubInstance(WinstonLoggerService), config);
    const factory = sandbox.createStubInstance(SpeechProviderFactory);
    factory.listTranscriptionCapabilities.callsFake(() => [file.getTranscriptionCapabilities()]);
    const live = new OpenAILiveTranscriptionProvider(config);
    factory.listLiveTranscriptionCapabilities.callsFake(() => [live.capability()]);
    factory.resolveLiveTranscription.returns({ provider: live, model: live.capability().models[0] });
    const service = new TranscriptionAppService(factory, config);
    const capabilities = service.capabilities();
    expect(capabilities.defaults).to.deep.equal({ file: 'openai/gpt-transcribe', live: 'openai/gpt-live-transcribe' });
    expect(capabilities.providers[0].access).to.equal('unverified');
    expect(capabilities.providers[0].models.find(model => model.id === 'openai/gpt-transcribe')?.modes).to.deep.equal(['file', 'file-stream', 'live']);
    expect(service.capabilities().providers[0].models).to.have.length(6);
  });

  it('uses the configured Google live default for limits without requiring an OpenAI binding', () => {
    const config = sandbox.createStubInstance(ConfigService);
    config.getOptionalString.returns('synthetic-key');
    const live = new GoogleLiveTranscriptionProvider(config);
    const factory = sandbox.createStubInstance(SpeechProviderFactory);
    factory.listTranscriptionCapabilities.returns([]);
    factory.listLiveTranscriptionCapabilities.returns([live.capability()]);
    factory.resolveLiveTranscription.withArgs('google/gemini-3.5-transcribe-live').returns({ provider: live, model: live.capability().models[0] });
    const capabilities = new TranscriptionAppService(factory, config).capabilities();
    expect(capabilities.defaults.live).to.equal('google/gemini-3.5-transcribe-live');
    expect(capabilities.limits.sessionMs).to.equal(600_000);
    sinon.assert.calledOnceWithExactly(factory.resolveLiveTranscription, capabilities.defaults.live);
  });

  it('discovers file-only deployments without resolving a missing live provider', () => {
    const config = sandbox.createStubInstance(ConfigService);
    config.getOptionalNumber.withArgs('ai.speech.transcription.live.idleMs').returns(45_000);
    const factory = sandbox.createStubInstance(SpeechProviderFactory);
    factory.listTranscriptionCapabilities.returns([]);
    factory.listLiveTranscriptionCapabilities.returns([]);
    const capabilities = new TranscriptionAppService(factory, config).capabilities();
    expect(capabilities.defaults.live).to.be.undefined;
    expect(capabilities.limits.idleMs).to.equal(45_000);
    sinon.assert.notCalled(factory.resolveLiveTranscription);
  });

  it('resolves qualified IDs and rejects provider conflicts without upstream work', async () => {
    const config = sandbox.createStubInstance(ConfigService);
    const provider = sandbox.createStubInstance(OpenAISpeechToTextProvider);
    provider.transcribe.resolves({ text: 'hello' });
    const factory = sandbox.createStubInstance(SpeechProviderFactory);
    factory.listTranscriptionCapabilities.returns([{ id: 'openai', configured: true, access: 'unverified', models: [{ id: 'openai/gpt-transcribe', providerModel: 'gpt-transcribe', displayName: 'Transcribe', modes: ['file'], settings: ['languages'], formats: ['wav'], maxUploadBytes: 1024 }] }]);
    factory.getSttProvider.withArgs('openai').returns(provider);
    const service = new TranscriptionAppService(factory, config);
    expect(await service.transcribe(Buffer.from('audio'), undefined, 'openai/gpt-transcribe')).to.deep.equal({ text: 'hello' });
    expect(provider.transcribe.firstCall.args[1]).to.equal('gpt-transcribe');
    const error = await service.transcribe(Buffer.from('audio'), 'groq', 'openai/gpt-transcribe').catch(error => error);
    expect(error.statusCode).to.equal(400); expect(provider.transcribe.calledOnce).to.equal(true);
  });

  it('uses the discovery default and Google limits for an omitted-model live configure', async () => {
    const config = sandbox.createStubInstance(ConfigService);
    config.getOptionalString.withArgs('ai.llm.providers.google.apiKey').returns('synthetic-key');
    const google = new GoogleLiveTranscriptionProvider(config);
    const openai = new OpenAILiveTranscriptionProvider(config);
    const cancel = sandbox.stub();
    const connect = sandbox.stub(google, 'connect').resolves({ append() {}, commit() {}, async stop() {}, cancel });
    const openaiConnect = sandbox.stub(openai, 'connect');
    const factory = new SpeechProviderFactory([], [], [], [], [], [openai, google]);
    const capabilities = new TranscriptionAppService(factory, config).capabilities();
    const app = new LiveTranscriptionAppService(factory);
    const events: LiveTranscriptionEvent[] = [];
    app.open('google-default', 'owner', event => events.push(event), () => undefined);
    try {
      await app.handle('google-default', 'owner', { type: 'transcription.configure', config: {} });
      expect(connect.firstCall.args[0].model).to.equal(capabilities.defaults.live);
      expect(events.at(-1)).to.include({ type: 'transcription.configured', model: capabilities.defaults.live });
      expect(events.at(-1)).to.have.deep.property('limits', capabilities.limits);
      sinon.assert.notCalled(openaiConnect);
    } finally { app.close('google-default', 'owner'); }
    sinon.assert.calledOnce(cancel);
  });

  it('isolates connections and permits Cancel while finalization is pending', async () => {
    const provider = sandbox.createStubInstance(OpenAILiveTranscriptionProvider);
    provider.limits.returns({ sessionMs: 900000, idleMs: 120000, finalizationMs: 30000, maxFrameBytes: 65536 });
    const session: LiveTranscriptionSession = { append: sandbox.stub(), commit: sandbox.stub(), stop: sandbox.stub().returns(new Promise(() => undefined)), cancel: sandbox.stub() };
    provider.connect.resolves(session);
    const app = new LiveTranscriptionAppService(liveFactory(provider)); const events: LiveTranscriptionEvent[] = [];
    const close = sandbox.stub(); app.open('connection', 'owner', event => events.push(event), close);
    const wrongOwner = await app.handle('connection', 'other', { type: 'transcription.configure', config: {} }).catch(error => error);
    expect(wrongOwner.statusCode).to.equal(400); expect(provider.connect.called).to.equal(false);
    await app.handle('connection', 'owner', { type: 'transcription.configure', config: {} });
    await app.handle('connection', 'owner', new Uint8Array(4800));
    await app.handle('connection', 'owner', { type: 'transcription.stop' });
    await app.handle('connection', 'owner', { type: 'transcription.cancel' });
    expect(events.at(-1)).to.include({ type: 'transcription.stopped', complete: false, sessionId: 'connection' });
    expect(events.every((event, index) => event.sequence === index + 1)).to.equal(true);
    expect(close.calledOnce).to.equal(true);
  });

  it('cleans up a late provider configuration after disconnect', async () => {
    const provider = sandbox.createStubInstance(OpenAILiveTranscriptionProvider);
    provider.limits.returns({ sessionMs: 900000, idleMs: 120000, finalizationMs: 30000, maxFrameBytes: 65536 });
    let ready!: (session: LiveTranscriptionSession) => void;
    provider.connect.returns(new Promise(resolve => { ready = resolve; }));
    const app = new LiveTranscriptionAppService(liveFactory(provider));
    app.open('a', 'owner', () => undefined, () => undefined);
    const configuring = app.handle('a', 'owner', { type: 'transcription.configure', config: {} });
    app.close('a', 'owner'); const cancel = sandbox.stub(); ready({ append() {}, commit() {}, async stop() {}, cancel });
    await configuring; expect(cancel.calledOnce).to.equal(true);
  });

  it('times out configuration and idle sessions and releases ownership', async () => {
    const clock = sandbox.useFakeTimers();
    const provider = sandbox.createStubInstance(OpenAILiveTranscriptionProvider);
    provider.limits.returns({ sessionMs: 900000, idleMs: 120000, finalizationMs: 30000, maxFrameBytes: 65536 });
    const cancel = sandbox.stub();
    provider.connect.resolves({ append() {}, commit() {}, async stop() {}, cancel });
    const app = new LiveTranscriptionAppService(liveFactory(provider)); const events: LiveTranscriptionEvent[] = []; const closed = sandbox.stub();
    app.open('waiting', 'owner', event => events.push(event), closed);
    await clock.tickAsync(10001);
    expect(events.at(-1)).to.include({ type: 'transcription.failure', code: 'speech_configuration_timeout' });
    app.open('active', 'owner', event => events.push(event), closed);
    await app.handle('active', 'owner', { type: 'transcription.configure', config: {} });
    await clock.tickAsync(120001);
    expect(events.at(-1)).to.include({ type: 'transcription.failure', code: 'speech_idle_timeout' });
    expect(cancel.calledOnce).to.equal(true); expect(closed.calledTwice).to.equal(true);
    expect(clock.countTimers()).to.equal(0);
  });

  it('rejects malformed messages and enforces per-owner connection limits', async () => {
    const provider = sandbox.createStubInstance(OpenAILiveTranscriptionProvider);
    const app = new LiveTranscriptionAppService(liveFactory(provider)); const events: LiveTranscriptionEvent[] = [];
    app.open('a', 'owner', event => events.push(event), () => undefined);
    app.open('b', 'owner', () => undefined, () => undefined);
    expect(() => app.open('c', 'owner', () => undefined, () => undefined)).to.throw('At most two');
    await app.handle('a', 'owner', { type: 'transcription.audio', audio: 'not base64!' });
    expect(events.at(-1)).to.include({ type: 'transcription.failure', code: 'speech_request_invalid' });
    expect(provider.connect.called).to.equal(false);
    app.close('b', 'owner');
  });
});

function liveFactory(provider: OpenAILiveTranscriptionProvider): SpeechProviderFactory {
  const factory = sinon.createStubInstance(SpeechProviderFactory);
  factory.resolveLiveTranscription.returns({ provider, model: { id: 'openai/gpt-live-transcribe', providerModel: 'gpt-live-transcribe', displayName: 'GPT Live Transcribe', settings: [], formats: [], modes: ['live'] } });
  return factory;
}
