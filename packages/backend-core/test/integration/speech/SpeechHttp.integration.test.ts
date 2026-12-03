import 'reflect-metadata';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import type { Server } from 'node:http';
import express from 'express';
import sinon from 'sinon';
import { SpeechController } from '../../../src/core/infrastructure/api/v1/controllers/media/SpeechController.js';
import { SpeechAppServiceImpl } from '../../../src/core/application/services/media/SpeechAppServiceImpl.js';
import { SpeechServiceImpl } from '../../../src/core/domain/services/media/SpeechServiceImpl.js';
import { SpeechProviderFactory } from '../../../src/core/domain/factories/speech/SpeechProviderFactory.js';
import { VoiceRepositoryImpl } from '../../../src/core/infrastructure/persistence/repositories/media/VoiceRepositoryImpl.js';
import { RealtimeConversationContextServiceImpl } from '../../../src/core/application/services/realtime/RealtimeConversationContextServiceImpl.js';
import { TranscriptionAppService } from '../../../src/core/application/services/media/TranscriptionAppService.js';
import { WinstonLoggerService } from '../../../src/core/infrastructure/services/logging/WinstonLoggerService.js';
import { SpeechAudioInspectorImpl } from '../../../src/core/infrastructure/ai/speech/tts/SpeechAudioInspectorImpl.js';
import type { TextToSpeechProvider } from '../../../src/core/domain/ports/speech/TextToSpeechProvider.js';
import { waveFixture } from '../../fixtures/speech/SpeechAudioFixture.ts';

describe('Speech controller and service HTTP binary contract', () => {
  let sandbox: sinon.SinonSandbox;
  let server: Server;
  let base: string;
  let synthesize: sinon.SinonStub<
    Parameters<TextToSpeechProvider['synthesizeSpeech']>,
    ReturnType<TextToSpeechProvider['synthesizeSpeech']>
  >;

  beforeEach(async () => {
    sandbox = sinon.createSandbox();
    synthesize = sandbox
      .stub<
        Parameters<TextToSpeechProvider['synthesizeSpeech']>,
        ReturnType<TextToSpeechProvider['synthesizeSpeech']>
      >()
      .resolves(waveFixture());
    const provider: TextToSpeechProvider = {
      id: 'fixture',
      synthesizeSpeech: synthesize,
      listVoices: async () => ({ name: 'fixture', voices: [] }),
    };
    const factory = sandbox.createStubInstance(SpeechProviderFactory);
    factory.getTtsProvider.returns(provider);
    const logger = sandbox.createStubInstance(WinstonLoggerService);
    const inspector = new SpeechAudioInspectorImpl();
    const service = new SpeechServiceImpl(
      factory,
      logger,
      sandbox.createStubInstance(VoiceRepositoryImpl),
      inspector,
    );
    const application = new SpeechAppServiceImpl(
      logger,
      service,
      sandbox.createStubInstance(RealtimeConversationContextServiceImpl),
      inspector,
    );
    const controller = new SpeechController(
      application,
      logger,
      sandbox.createStubInstance(TranscriptionAppService),
      inspector,
    );
    const app = express();
    app.use(express.json());
    // A controlled actor fixture exercises this transport boundary, not production login.
    app.use((req, _res, next) => {
      Reflect.set(req, 'userId', req.get('x-fixture-user'));
      next();
    });
    app.post(
      ['/api/v1/audio/speech/tts/synthesize', '/api/v1/speech/tts/synthesize'],
      controller.synthesize.bind(controller),
    );
    server = await new Promise<Server>((resolve) => {
      const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    const address = server.address();
    assert(address && typeof address === 'object');
    base = `http://127.0.0.1:${address.port}`;
  });
  afterEach(async () => {
    server?.closeAllConnections();
    if (server) await new Promise<void>((done) => server.close(() => done()));
    sandbox.restore();
  });

  const aliases = ['/api/v1/audio/speech/tts/synthesize', '/api/v1/speech/tts/synthesize'];
  const headers = { 'Content-Type': 'application/json', 'x-fixture-user': 'synthetic-owner' };

  it('rejects a missing actor before provider execution', async () => {
    const response = await fetch(base + aliases[0], {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Synthetic speech', voiceName: 'Kore', platform: 'fixture' }),
      signal: AbortSignal.timeout(5000),
    });
    assert.equal(response.status, 401);
    sinon.assert.notCalled(synthesize);
  });

  for (const route of aliases) {
    it(`preserves original WAV bytes, native model and style through ${route}`, async () => {
      const response = await fetch(base + route, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          text: 'Synthetic speech',
          voiceName: 'Kore',
          platform: 'fixture',
          model: 'custom/native-model',
          instructions: 'Calm',
        }),
        signal: AbortSignal.timeout(5000),
      });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('content-type'), 'audio/wav');
      assert.match(response.headers.get('content-disposition') ?? '', /speech\.wav/);
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), waveFixture());
      sinon.assert.calledOnce(synthesize);
      assert.deepEqual(synthesize.firstCall.args.slice(0, 4), [
        'Synthetic speech',
        'Kore',
        'custom/native-model',
        'Calm',
      ]);
    });
  }

  it('keeps legacy tagless MP3 bytes and advertises their actual format', async () => {
    const bytes = await readFile(new URL('../../fixtures/speech/tone-no-id3.mp3', import.meta.url));
    synthesize.resolves(bytes);
    const response = await fetch(base + aliases[0], {
      method: 'POST',
      headers,
      body: JSON.stringify({
        text: 'Synthetic legacy speech',
        voiceName: 'Kore',
        platform: 'fixture',
      }),
      signal: AbortSignal.timeout(5000),
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'audio/mpeg');
    assert.match(response.headers.get('content-disposition') ?? '', /speech\.mp3/);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
  });

  it('rejects a provider HTML response without a legacy retry or audio success', async () => {
    synthesize.resolves(Buffer.from('<html>private upstream error</html>'));
    const response = await fetch(base + aliases[0], {
      method: 'POST',
      headers,
      body: JSON.stringify({ text: 'Synthetic speech', voiceName: 'Kore', platform: 'fixture' }),
      signal: AbortSignal.timeout(5000),
    });
    assert.equal(response.status, 502);
    assert.equal(
      ((await response.json()) as { code: string }).code,
      'speech_synthesis_invalid_output',
    );
    sinon.assert.calledOnce(synthesize);
  });

  it('propagates an actual HTTP disconnect to the provider without another synthesis', async () => {
    let ready!: () => void;
    let cancelled!: () => void;
    const started = new Promise<void>((resolve) => {
      ready = resolve;
    });
    const aborted = new Promise<void>((resolve) => {
      cancelled = resolve;
    });
    synthesize.callsFake(async (_text, _voice, _model, _style, options) => {
      assert(options?.abortSignal);
      ready();
      return new Promise<Buffer>((_resolve, reject) =>
        options.abortSignal!.addEventListener(
          'abort',
          () => {
            cancelled();
            reject(new Error('Fixture stopped'));
          },
          { once: true },
        ),
      );
    });
    const controller = new AbortController();
    const response = fetch(base + aliases[0], {
      method: 'POST',
      headers,
      body: JSON.stringify({
        text: 'Synthetic cancellation',
        voiceName: 'Kore',
        platform: 'fixture',
      }),
      signal: controller.signal,
    });
    const rejected = assert.rejects(response);
    await started;
    controller.abort();
    await rejected;
    await aborted;
    sinon.assert.calledOnce(synthesize);
  }).timeout(5000);
});
