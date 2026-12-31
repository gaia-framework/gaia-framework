import 'reflect-metadata';
import assert from 'node:assert/strict';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import type { ElevenLabsClient } from '@elevenlabs/elevenlabs-js';
import { WinstonLoggerService } from '../../services/logging/WinstonLoggerService.js';
import { ElevenLabsClientLoader } from './ElevenLabsClientLoader.js';
import { ElevenLabsCloningProvider } from './cloning/ElevenLabsCloningProvider.js';
import { ElevenLabsTextToSpeechProvider } from './tts/ElevenLabsTextToSpeechProvider.js';
import ElevenLabsSpeechToTextProvider from './stt/ElevenLabsSpeechToTextProvider.js';

describe('ElevenLabs speech requests after deferred SDK loading', () => {
  const sandbox = sinon.createSandbox();

  afterEach(() => sandbox.restore());

  function fixture() {
    const config = sandbox.createStubInstance(ConfigService);
    config.getString.withArgs('ai.speech.providers.elevenlabs.apiKey').returns('fixture-key');
    config.getOptionalString
      .withArgs('ai.speech.providers.elevenlabs.apiKey')
      .returns('fixture-key');
    const logger = sandbox.createStubInstance(WinstonLoggerService);
    const subscription = sandbox
      .stub()
      .resolves({
        characterCount: 0,
        characterLimit: 100,
        voiceSlotsUsed: 0,
        voiceLimit: 5,
        canUseInstantVoiceCloning: true,
        status: 'active',
      });
    const synthesis = sandbox.stub().resolves(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(Buffer.from('fixture audio'));
          controller.close();
        },
      }),
    );
    const transcription = sandbox
      .stub()
      .resolves({ languageCode: 'eng', languageProbability: 1, text: 'fixture transcript' });
    const create = sandbox.stub().resolves({ voiceId: 'voice-created' });
    const remove = sandbox.stub().resolves();
    const search = sandbox.stub().resolves({ voices: [] });
    const voice = sandbox.stub().resolves({ voiceId: 'selected', name: 'Fixture' });
    const client = {
      user: { subscription: { get: subscription } },
      textToSpeech: { convert: synthesis },
      speechToText: { convert: transcription },
      voices: { ivc: { create }, delete: remove, search, get: voice },
    } as unknown as ElevenLabsClient;
    const load = sandbox
      .stub(ElevenLabsClientLoader.prototype, 'getClient')
      .callsFake(async (signal) => {
        signal?.throwIfAborted();
        return client;
      });
    return {
      config,
      logger,
      subscription,
      synthesis,
      transcription,
      create,
      remove,
      search,
      voice,
      load,
    };
  }

  it('keeps provider construction and model catalogs independent of SDK initialization', () => {
    const { config, logger, load } = fixture();
    const synthesis = new ElevenLabsTextToSpeechProvider(logger, config);
    const transcription = new ElevenLabsSpeechToTextProvider(config);
    const cloning = new ElevenLabsCloningProvider(logger, config);
    assert.equal(synthesis.getModels()[0].id, 'elevenlabs/eleven_multilingual_v2');
    assert.equal(transcription.getModels()[0].id, 'elevenlabs/scribe_v1');
    assert.equal(transcription.getTranscriptionCapabilities().configured, true);
    assert.equal(cloning.id, 'elevenlabs');
    sinon.assert.notCalled(load);
  });

  it('skips the SDK and network during voice discovery without a usable key', async () => {
    const { config, logger, load, search } = fixture();
    for (const key of [undefined, '', '   ']) {
      config.getOptionalString.withArgs('ai.speech.providers.elevenlabs.apiKey').returns(key);
      const provider = new ElevenLabsTextToSpeechProvider(logger, config);
      assert.deepEqual(await provider.listVoices(), { name: 'elevenlabs', voices: [] });
    }

    sinon.assert.notCalled(load);
    sinon.assert.notCalled(search);
    sinon.assert.notCalled(logger.error);
  });

  it('lists configured voices with the provider label and external voice ID', async () => {
    const { config, logger, search } = fixture();
    search.resolves({ voices: [{ voiceId: 'sample', name: 'Sample' }] });
    const provider = new ElevenLabsTextToSpeechProvider(logger, config);

    assert.deepEqual(await provider.listVoices(), {
      name: 'elevenlabs',
      voices: [{ id: 'sample', name: 'Sample', language: 'Multilingual', gender: 'unknown' }],
    });
    sinon.assert.calledOnce(search);
  });

  it('shares concurrent discovery, releases failures and limits retries to voice reads', async () => {
    const { config, logger, search } = fixture();
    const provider = new ElevenLabsTextToSpeechProvider(logger, config);
    search.onFirstCall().rejects(Object.assign(new Error('private response'), { statusCode: 503 }));
    search.onSecondCall().resolves({ voices: [{ voiceId: 'sample', name: 'Sample' }] });
    const requests = await Promise.all([provider.listVoices(), provider.listVoices()]);
    sinon.assert.calledOnce(search);
    assert.equal(search.firstCall.args[1].maxRetries, 1);
    assert.ok(requests.every((list) => list.voices.length === 0));
    sinon.assert.calledOnceWithExactly(logger.error, 'Error listing ElevenLabs voices (HTTP 503).');
    assert.equal((await provider.listVoices()).voices[0].id, 'sample');
    sinon.assert.calledTwice(search);
  });

  it('preserves TTS subscription checks, conversion arguments, signal and zero retries', async () => {
    const { config, logger, subscription, synthesis, load } = fixture();
    const provider = new ElevenLabsTextToSpeechProvider(logger, config);
    const controller = new AbortController();
    assert.deepEqual(
      await provider.synthesizeSpeech('Hello', 'voice-1', undefined, undefined, {
        abortSignal: controller.signal,
      }),
      Buffer.from('fixture audio'),
    );
    sinon.assert.calledOnce(subscription);
    sinon.assert.calledOnce(synthesis);
    assert.deepEqual(synthesis.firstCall.args, [
      'voice-1',
      {
        text: 'Hello',
        modelId: 'eleven_multilingual_v2',
        voiceSettings: { stability: 0.5, similarityBoost: 0.5 },
      },
      { abortSignal: controller.signal, maxRetries: 0 },
    ]);
    assert(load.args.every(([signal]) => signal === controller.signal));
  });

  it('rejects invalid or cancelled TTS before SDK initialization and honors quota failures', async () => {
    const { config, logger, load, subscription, synthesis } = fixture();
    const provider = new ElevenLabsTextToSpeechProvider(logger, config);
    await assert.rejects(provider.synthesizeSpeech('Hello'), /Voice name is required/);
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(
      provider.synthesizeSpeech('Hello', 'voice', undefined, undefined, {
        abortSignal: controller.signal,
      }),
      (error) => error === controller.signal.reason,
    );
    sinon.assert.notCalled(load);
    subscription.resolves({ characterCount: 100, characterLimit: 100 });
    await assert.rejects(provider.synthesizeSpeech('Hello', 'voice'), /Character limit reached/);
    sinon.assert.notCalled(synthesis);
  });

  it('preserves transcription file metadata, model, settings, deadline and zero retries', async () => {
    const { config, transcription, load } = fixture();
    const provider = new ElevenLabsSpeechToTextProvider(config);
    const controller = new AbortController();
    assert.deepEqual(
      await provider.transcribe(Buffer.from('audio'), 'scribe_v1', {
        fileName: 'fixture.wav',
        mimeType: 'audio/wav',
        languages: ['fra'],
        abortSignal: controller.signal,
      }),
      { text: 'fixture transcript', languages: [{ code: 'eng' }] },
    );
    sinon.assert.calledOnce(transcription);
    const [request, options] = transcription.firstCall.args;
    assert.equal(request.file.name, 'fixture.wav');
    assert.equal(request.file.type, 'audio/wav');
    assert.equal(await request.file.text(), 'audio');
    assert.deepEqual(
      { ...request, file: undefined },
      {
        file: undefined,
        modelId: 'scribe_v1',
        tagAudioEvents: true,
        languageCode: 'fra',
        diarize: true,
      },
    );
    assert.equal(options.timeoutInSeconds, 120);
    assert.equal(options.maxRetries, 0);
    assert.equal(options.abortSignal, load.firstCall.args[0]);
    controller.abort();
    assert.equal(options.abortSignal.aborted, true);
  });

  it('preserves transcription cancellation and provider failure normalization', async () => {
    const { config, transcription } = fixture();
    const provider = new ElevenLabsSpeechToTextProvider(config);
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(
      provider.transcribe(Buffer.from('audio'), undefined, {
        abortSignal: controller.signal,
      }),
      (error) =>
        !!error &&
        typeof error === 'object' &&
        'code' in error &&
        error.code === 'speech_recognition_cancelled',
    );
    sinon.assert.notCalled(transcription);
    transcription.rejects({ statusCode: 429 });
    await assert.rejects(
      provider.transcribe(Buffer.from('audio')),
      (error) =>
        !!error &&
        typeof error === 'object' &&
        'code' in error &&
        error.code === 'speech_provider_rate_limit',
    );
  });

  it('preserves cloning subscription guards and the upload argument shape', async () => {
    const { config, logger, create, subscription } = fixture();
    const provider = new ElevenLabsCloningProvider(logger, config);
    const file = {
      originalname: 'voice.wav',
      buffer: Buffer.from('voice'),
      mimetype: 'audio/wav',
      size: 5,
    };
    assert.deepEqual(
      await provider.cloneVoice({
        name: 'Fixture',
        description: 'Voice',
        metadata: '{"userId":"owner"}',
        files: [file],
      }),
      { externalVoiceId: 'voice-created', provider: 'elevenlabs', requiresVerification: undefined },
    );
    assert.deepEqual(create.firstCall.args, [
      {
        description: 'Voice',
        name: 'Fixture',
        labels: '{"userId":"owner"}',
        files: [{ name: 'voice.wav', data: file.buffer }],
      },
      { maxRetries: 0, timeoutInSeconds: 120 },
    ]);
    subscription.resolves({
      voiceSlotsUsed: 5,
      voiceLimit: 5,
      canUseInstantVoiceCloning: true,
      status: 'active',
    });
    await assert.rejects(
      provider.cloneVoice({ name: 'Fixture', files: [file] }),
      /no available voice slots/,
    );
    sinon.assert.calledOnce(create);
  });

  it('preserves owned cloning voice filtering, deletion and list failure fallback', async () => {
    const { config, logger, search, remove } = fixture();
    const provider = new ElevenLabsCloningProvider(logger, config);
    search.resolves({
      voices: [
        { voiceId: 'owned', labels: { userId: 'owner' } },
        { voiceId: 'other', labels: { userId: 'someone-else' } },
      ],
    });
    assert.deepEqual(
      (await provider.listVoices('owner')).map((voice) => voice.voiceId),
      ['owned'],
    );
    assert.deepEqual(search.firstCall.args, [{ search: 'owner' }]);
    await provider.deleteVoice('owned');
    assert.deepEqual(remove.firstCall.args, ['owned', { maxRetries: 0, timeoutInSeconds: 30 }]);
    search.rejects(new Error('Provider unavailable'));
    assert.deepEqual(await provider.listVoices('owner'), []);
  });
});
