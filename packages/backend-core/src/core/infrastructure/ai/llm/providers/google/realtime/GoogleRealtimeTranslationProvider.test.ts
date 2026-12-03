import { strict as assert } from 'node:assert';
import { EventEmitter } from 'node:events';
import { ConfigService } from '@gaia-framework/config';
import sinon from 'sinon';
import WebSocket from 'ws';
import { GoogleRealtimeTranslationProvider } from './GoogleRealtimeTranslationProvider.js';

describe('GoogleRealtimeTranslationProvider', () => {
  const sandbox = sinon.createSandbox();
  let provider: GoogleRealtimeTranslationProvider;
  let events: EventEmitter;
  let socket: sinon.SinonStubbedInstance<WebSocket>;
  let responses: sinon.SinonStub;
  let errors: sinon.SinonStub;

  beforeEach(() => {
    const config = sandbox.createStubInstance(ConfigService);
    config.getOptionalString.withArgs('ai.llm.providers.google.apiKey').returns('configured');
    events = new EventEmitter();
    socket = sandbox.createStubInstance(WebSocket);
    socket.on.callsFake(((name: string, listener: (...args: unknown[]) => void) => {
      events.on(name, listener);
      return socket;
    }) as typeof socket.on);
    Object.defineProperty(socket, 'readyState', { value: WebSocket.OPEN });
    Object.defineProperty(socket, 'bufferedAmount', { value: 0 });

    provider = new class extends GoogleRealtimeTranslationProvider {
      protected override createSocket() { return socket; }
    }(config);
    responses = sandbox.stub();
    errors = sandbox.stub();
    provider.onResponse(responses);
    provider.onError(errors);
  });

  afterEach(() => {
    provider.closeConnection('call');
    sandbox.restore();
  });

  function receive(event: object) {
    events.emit('message', Buffer.from(JSON.stringify(event)));
  }

  async function connect() {
    const opened = provider.openTranslationConnectionIfNotExists('call', { targetLanguage: 'pt-BR' });
    events.emit('open');
    receive({ setupComplete: {} });
    return opened;
  }

  it('uses translation-only setup, preserves regional target codes, and labels GAIA PCM accurately', async () => {
    assert.equal(await connect(), socket);
    const frame = new Uint8Array([0, 1, 2, 3]);
    await provider.sendTranslationAudio(frame, 'call');

    assert.deepEqual(socket.send.getCalls().map(call => JSON.parse(call.args[0] as string)), [
      { setup: {
        model: 'models/gemini-4-live-translate',
        inputAudioTranscription: {}, outputAudioTranscription: {},
        generationConfig: { responseModalities: ['AUDIO'], translationConfig: { targetLanguageCode: 'pt-BR' } },
      } },
      { realtimeInput: { audio: { data: Buffer.from(frame).toString('base64'), mimeType: 'audio/pcm;rate=24000' } } },
    ]);
    assert.equal(provider.capability().configured, true);
    assert.ok(provider.listSupportedTranslationLanguages().some(language => language.code === 'zh-Hant'));
  });

  it('forwards both transcripts and every audio part from one envelope without repeating a final transcript', async () => {
    await connect();
    receive({ serverContent: {
      inputTranscription: { languageCode: 'en', text: 'Good morning.', finished: true },
      outputTranscription: { languageCode: 'pt-BR', text: 'Bom dia.', finished: true },
      modelTurn: { parts: ['AQI=', 'AwQ='].map(data => ({ inlineData: { mimeType: 'audio/pcm;rate=24000', data } })) },
      turnComplete: true,
    } });

    assert.deepEqual(responses.args.map(([payload]) => payload.data), [
      { type: 'realtime.translation.input_transcript.delta', delta: 'Good morning.', languageCode: 'en' },
      { type: 'realtime.translation.input_transcript.done' },
      { type: 'realtime.translation.output_transcript.delta', delta: 'Bom dia.', languageCode: 'pt-BR' },
      { type: 'realtime.translation.output_transcript.done' },
      { type: 'realtime.translation.output_audio.delta', delta: 'AQI=' },
      { type: 'realtime.translation.output_audio.delta', delta: 'AwQ=' },
      { type: 'realtime.translation.output_audio.done' },
    ]);
  });

  it('rejects invalid configurations and fails closed when the continuous audio stream drops', async () => {
    await assert.rejects(provider.openTranslationConnectionIfNotExists('call', { model: 'gemini-4-live', targetLanguage: 'es' }), /model/);
    await assert.rejects(provider.openTranslationConnectionIfNotExists('call', { targetLanguage: 'pt' }), /target language/);
    await assert.rejects(provider.openTranslationConnectionIfNotExists('call', { targetLanguage: 'es', noiseReductionEnabled: true }), /noise reduction/);
    await connect();
    events.emit('close', 1006);
    sinon.assert.calledOnce(errors);
    assert.equal(errors.firstCall.args[0].error.code, 'realtime_connection_lost');
    await assert.rejects(provider.sendTranslationAudio(new Uint8Array([0, 0]), 'call'), /Configure/);
  });
});
