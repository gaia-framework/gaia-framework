import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { MiniMaxTextToSpeechProvider } from './tts/MiniMaxTextToSpeechProvider.js';
import { MiniMaxSpeechToTextProvider } from './stt/MiniMaxSpeechToTextProvider.js';
import { MiniMaxCloningProvider } from './cloning/MiniMaxCloningProvider.js';
import { FfmpegAudioProcessingService } from '../../services/audio/FfmpegAudioProcessingService.js';
import { decodeTranscriptionWav } from '../../services/audio/TranscriptionWav.js';
import { transcriptionRejection } from '../../../domain/services/media/TranscriptionPolicy.js';
import { WinstonLoggerService } from '../../services/logging/WinstonLoggerService.js';
import { SpeechProviderFactory } from '../../../domain/factories/speech/SpeechProviderFactory.js';
import { SpeechServiceImpl } from '../../../domain/services/media/SpeechServiceImpl.js';
import VoiceServiceImpl from '../../../domain/services/media/VoiceServiceImpl.js';
import { SpeechAudioInspectorImpl } from './tts/SpeechAudioInspectorImpl.js';
import { VoiceRepositoryImpl } from '../../persistence/repositories/media/VoiceRepositoryImpl.js';
import { SpeechSynthesisError } from '../../../domain/errors/SpeechSynthesisError.js';

describe('MiniMax speech adapters', () => {
  const sandbox = sinon.createSandbox();
  afterEach(() => sandbox.restore());
  function setup() {
    const config = sandbox.createStubInstance(ConfigService);
    config.getOptionalBoolean.returns(true);
    config.getOptionalString.withArgs('ai.speech.providers.minimax.apiKey').returns('synthetic');
    const audio = sandbox.createStubInstance(FfmpegAudioProcessingService);
    const log = sandbox.createStubInstance(WinstonLoggerService);
    const tts = new MiniMaxTextToSpeechProvider(config, new SpeechAudioInspectorImpl());
    const stt = new MiniMaxSpeechToTextProvider(config, audio);
    const clone = new MiniMaxCloningProvider(config, audio, log);
    const fetch = sandbox.stub(globalThis, 'fetch');
    return { config, audio, log, tts, stt, clone, fetch };
  }

  it('keeps the public catalog and both synthesis paths isolated from other owners and raw IDs', async () => {
    const { tts, log, fetch, clone } = setup();
    const mp3 = await readFile(
      new URL('../../../../../test/fixtures/speech/tone-no-id3.mp3', import.meta.url),
    );
    const calls: string[] = [];
    fetch.callsFake(async (url, options) => {
      const body = JSON.parse(String(options?.body));
      if (String(url).endsWith('/get_voice')) {
        assert.deepEqual(body, { voice_type: 'system' });
        return Response.json({
          base_resp: { status_code: 0 },
          system_voice: [{ voice_id: 'public-narrator' }],
          voice_cloning: [{ voice_id: 'remote-private-id' }],
        });
      }
      calls.push(body.voice_setting.voice_id);
      return Response.json({
        base_resp: { status_code: 0 },
        data: { status: 2, audio: mp3.toString('hex') },
      });
    });
    const factory = sandbox.createStubInstance(SpeechProviderFactory);
    factory.getTtsProvider.returns(tts);
    factory.getCloningProvider.returns(clone);
    const repo = sandbox.createStubInstance(VoiceRepositoryImpl);
    const record = {
      id: 'owned-gaia-id',
      userId: 'alice',
      name: 'Reading voice',
      provider: 'minimax',
      externalVoiceId: 'remote-private-id',
      createdAt: new Date(0),
    };
    repo.getVoiceByNameAndUserId.resolves(null);
    repo.getVoiceByNameAndUserId.withArgs(record.name, 'alice').resolves(record);
    repo.getVoiceById.withArgs(record.id).resolves(record);
    repo.getVoicesByUser.withArgs('alice').resolves([record]);
    repo.getVoicesByUser.withArgs('bob').resolves([]);
    const service = new SpeechServiceImpl(factory, log, repo, new SpeechAudioInspectorImpl());
    const voices = new VoiceServiceImpl([tts], factory, repo);
    assert.deepEqual(
      (await voices.listVoices('bob')).platforms[0].voices.map((v) => v.name),
      ['public-narrator'],
    );
    assert.deepEqual(
      (await voices.listVoices('alice')).platforms[0].voices.map((v) => v.name),
      ['public-narrator', record.name],
    );
    assert.deepEqual(await voices.listOwnedVoices('bob'), []);
    repo.getVoicesByUser.withArgs('alice').resolves([{ ...record, name: 'public-narrator' }]);
    assert.deepEqual(
      (await voices.listVoices('alice')).platforms[0].voices.map((v) => v.name),
      ['public-narrator'],
    );
    const callerOptions = {
      abortSignal: new AbortController().signal,
      ownedVoice: { externalVoiceId: record.externalVoiceId },
    };
    for (const voice of [record.name, record.id, record.externalVoiceId]) {
      await assert.rejects(
        service.synthesizeSpeech('hi', 'bob', voice, 'minimax'),
        SpeechSynthesisError,
      );
      await assert.rejects(
        service.synthesizeSpeechResult(
          'hi',
          'bob',
          voice,
          'minimax',
          undefined,
          undefined,
          callerOptions,
        ),
        SpeechSynthesisError,
      );
    }
    await assert.rejects(voices.deleteVoice('bob', record.id), { status: 404 });
    assert.deepEqual(calls, []);
    await service.synthesizeSpeechResult('hi', 'alice', record.name, 'minimax');
    repo.getVoiceByNameAndUserId.withArgs('public-narrator', 'alice').resolves({
      ...record,
      name: 'public-narrator',
    });
    await service.synthesizeSpeech('hi', 'alice', 'public-narrator', 'minimax');
    await service.synthesizeSpeech('hi', 'bob', 'public-narrator', 'minimax');
    assert.deepEqual(calls, [record.externalVoiceId, record.externalVoiceId, 'public-narrator']);
  });

  it('checks enablement and rejects in-envelope quota errors or malformed audio', async () => {
    const { config, tts, stt, fetch } = setup();
    config.getOptionalBoolean.returns(false);
    assert.deepEqual(tts.getModels(), []);
    assert.equal(stt.getTranscriptionCapabilities().configured, false);
    config.getOptionalBoolean.returns(true);
    fetch.onFirstCall().resolves(
      Response.json({
        base_resp: { status_code: 0 },
        system_voice: [{ voice_id: 'English_expressive_narrator' }],
      }),
    );
    fetch
      .onSecondCall()
      .resolves(Response.json({ base_resp: { status_code: 1008, status_msg: 'private detail' } }));
    await assert.rejects(tts.synthesizeSpeech('hello'), { category: 'quota' });
    fetch.onThirdCall().resolves(
      Response.json({
        base_resp: { status_code: 0 },
        system_voice: [{ voice_id: 'English_expressive_narrator' }],
      }),
    );
    fetch
      .onCall(3)
      .resolves(Response.json({ base_resp: { status_code: 0 }, data: { status: 2, audio: 'xz' } }));
    await assert.rejects(tts.synthesizeSpeech('hello'), { category: 'invalid_output' });
  });

  it('rejects malformed JSON and mislabeled audio from the provider', async () => {
    const { tts, stt, fetch } = setup();
    const publicVoice = {
      base_resp: { status_code: 0 },
      system_voice: [{ voice_id: 'English_expressive_narrator' }],
    };
    fetch.onCall(0).resolves(Response.json(publicVoice));
    fetch
      .onCall(1)
      .resolves(
        Response.json({ base_resp: { status_code: 0 }, data: { status: 2, audio: '49443300' } }),
      );
    await assert.rejects(tts.synthesizeSpeech('hello'), { category: 'invalid_output' });

    fetch.onCall(2).resolves(new Response('{broken'));
    await assert.rejects(stt.transcribe(Buffer.from('audio')), { statusCode: 502 });
  });

  it('posts ASR multipart with language in the header and maps only requested annotations', async () => {
    const { stt, fetch } = setup();
    fetch.callsFake(async (url, options) => {
      assert.equal(url, 'https://api.minimax.io/v1/speech_to_text');
      assert.equal(new Headers(options?.headers).get('language'), 'en');
      const form = options!.body as FormData;
      assert.equal(form.get('model'), 'asr-1.0');
      assert.equal(form.get('response_format'), 'verbose_json');
      assert.equal((form.get('file') as File).name, 'sample.wav');
      return Response.json({
        text: 'Hi.',
        segments: [{ id: 0, start: 0.1, end: 1, speaker: 'S1', text: 'Hi.' }],
      });
    });
    assert.deepEqual(
      await stt.transcribe(Buffer.from('audio'), 'minimax/asr-1.0', {
        fileName: '../sample.wav',
        languages: ['en'],
        diarization: true,
      }),
      { text: 'Hi.', segments: [{ id: '0', text: 'Hi.', speaker: 'S1' }] },
    );
  });

  it('returns SSE deltas and requires a terminal event, rejecting annotations before transmission', async () => {
    const { stt, fetch } = setup();
    assert.equal(
      stt.getTranscriptionCapabilities().models[0].annotationsRequireCompletedFile,
      true,
    );
    const sse = (body: string) =>
      new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
    const delta = 'data: {"index":0,"delta":"Hi.","finish":false}\n\n';
    fetch.onFirstCall().resolves(sse(delta + 'data: {"index":1,"delta":"","finish":true}\n\n'));
    fetch.onSecondCall().resolves(sse(delta));
    const events = [];
    for await (const event of stt.streamTranscription(Buffer.from('audio'))) {
      events.push(event);
    }
    assert.deepEqual(events, [
      { type: 'transcript.delta', delta: 'Hi.' },
      { type: 'transcript.completed', result: { text: 'Hi.' } },
    ]);
    const drain = async (timestamps = false) => {
      for await (const _ of stt.streamTranscription(Buffer.from('audio'), undefined, {
        timestamps,
      })) {
        /* consume */
      }
    };
    await assert.rejects(drain(), { statusCode: 502 });
    await assert.rejects(drain(true), { statusCode: 400 });
    assert.equal(fetch.callCount, 2);
  });

  it('keeps the owner record until MiniMax confirms deletion of the requested clone', async () => {
    const { clone, fetch } = setup();
    const factory = sandbox.createStubInstance(SpeechProviderFactory);
    factory.getCloningProvider.withArgs('minimax').returns(clone);
    const repo = sandbox.createStubInstance(VoiceRepositoryImpl);
    repo.getVoiceById.withArgs('local-id').resolves({
      id: 'local-id',
      userId: 'owner',
      name: 'Personal',
      provider: 'minimax',
      externalVoiceId: 'remote-id',
      createdAt: new Date(0),
    });
    const voices = new VoiceServiceImpl([], factory, repo);
    const deleteVoice = () => voices.deleteVoice('owner', 'local-id');
    fetch.withArgs('https://api.minimax.io/v1/get_voice').callsFake(async () =>
      Response.json({ base_resp: { status_code: 0 }, voice_cloning: [] }),
    );
    const deletion = fetch.withArgs('https://api.minimax.io/v1/delete_voice');
    deletion.onFirstCall().resolves(Response.json({ base_resp: { status_code: 2013 } }));
    deletion.onSecondCall().rejects(new Error('connection lost'));
    deletion.onThirdCall().resolves(
      Response.json({ base_resp: { status_code: 0 }, voice_id: 'different' }),
    );

    for (const category of ['validation', 'transport', 'invalid_output']) {
      await assert.rejects(deleteVoice(), { category });
      sinon.assert.notCalled(repo.deleteVoice);
    }

    deletion.onCall(3).resolves(
      Response.json({ base_resp: { status_code: 0 }, voice_id: 'remote-id' }),
    );
    await deleteVoice();
    sinon.assert.calledOnceWithExactly(repo.deleteVoice, 'local-id');
    assert.equal(fetch.callCount, 4);
    assert.deepEqual(JSON.parse(String(fetch.lastCall.args[1]?.body)), {
      voice_type: 'voice_cloning',
      voice_id: 'remote-id',
    });
  });

  it('accepts an explicit missing voice on deletion and rejects the same code on lookup', async () => {
    const { clone, tts, fetch } = setup();
    fetch.callsFake(async () => Response.json({ base_resp: { status_code: 2054 } }));

    await clone.deleteVoice('remote-id');
    await assert.rejects(tts.listVoices(), SpeechSynthesisError);

    assert.deepEqual(fetch.getCalls().map(call => call.args[0]), [
      'https://api.minimax.io/v1/delete_voice',
      'https://api.minimax.io/v1/get_voice',
    ]);
  });

  it('rejects an undecodable clone sample before upload', async () => {
    const { clone, audio, fetch } = setup();
    audio.toTranscriptionWav.rejects(transcriptionRejection('Invalid PCM audio length.'));
    await assert.rejects(
      clone.cloneVoice({
        name: 'Synthetic',
        files: [
          { originalname: 'invalid.wav', buffer: Buffer.alloc(1), size: 1, mimetype: 'audio/wav' },
        ],
      }),
      { status: 400 },
    );
    sinon.assert.notCalled(fetch);
  });

  it('reports saturated local converters as temporarily unavailable before upload', async () => {
    const { clone, audio, fetch } = setup();
    audio.toTranscriptionWav.callsFake(decodeTranscriptionWav);
    const sample = Buffer.alloc(1);
    const signal = AbortSignal.timeout(5_000);
    const active = Promise.allSettled([
      decodeTranscriptionWav(sample, signal),
      decodeTranscriptionWav(sample, signal),
    ]);
    try {
      await assert.rejects(
        clone.cloneVoice({
          name: 'Synthetic',
          files: [
            { originalname: 'sample.wav', buffer: sample, size: sample.length, mimetype: 'audio/wav' },
          ],
        }),
        { status: 503, message: /try again/i },
      );
      sinon.assert.notCalled(fetch);
    } finally {
      await active;
    }
  });

  it('reports an invalid upload response as a provider failure before cloning', async () => {
    const { clone, audio, fetch } = setup();
    audio.toTranscriptionWav.resolves(Buffer.alloc(44 + 10 * 48_000));
    fetch.resolves(Response.json({ base_resp: { status_code: 0 }, file: {} }));

    await assert.rejects(
      clone.cloneVoice({
        name: 'Synthetic',
        files: [
          {
            originalname: 'synthetic.wav',
            mimetype: 'audio/wav',
            buffer: Buffer.alloc(1),
            size: 1,
          },
        ],
      }),
      { category: 'invalid_output' },
    );

    sinon.assert.calledOnce(fetch);
  });

  it('cleans uploaded source audio after a failed clone and preserves its exact int64 ID', async () => {
    const { clone, audio, fetch } = setup();
    audio.toTranscriptionWav.resolves(Buffer.alloc(44 + 10 * 48_000));
    fetch
      .onFirstCall()
      .resolves(
        new Response('{"file":{"file_id":9223372036854775806},"base_resp":{"status_code":0}}'),
      );
    fetch.onSecondCall().resolves(Response.json({ base_resp: { status_code: 1008 } }));
    fetch.onThirdCall().resolves(Response.json({ base_resp: { status_code: 0 } }));
    await assert.rejects(
      clone.cloneVoice({
        name: 'Personal',
        files: [
          { originalname: 'fixture.wav', buffer: Buffer.from([1]), size: 1, mimetype: 'audio/wav' },
        ],
      }),
      { category: 'quota' },
    );
    assert.match(String(fetch.secondCall.args[1]?.body), /"file_id":9223372036854775806,/);
    assert.deepEqual(
      fetch.thirdCall.args[1]?.body,
      '{"file_id":9223372036854775806,"purpose":"voice_clone"}',
    );
  });
});
