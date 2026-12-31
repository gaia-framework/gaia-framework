import assert from 'node:assert/strict';
import sinon from 'sinon';
import type { VoiceModelCatalogService } from '../../../../../src/core/application/services/voice/session/VoiceModelCatalogService.js';
import type { VoiceModel } from '../../../../../src/core/domain/models/voice/VoiceSession.js';
import type { VoiceProviderEvent } from '../../../../../src/core/domain/ports/speech/VoiceProvider.js';
import type { ManagedCall } from '../../../../../src/infrastructure/code/speech/ManagedCall.js';
import { liveConnection } from '../../../../../src/infrastructure/code/speech/providers/LiveConnection.js';

describe('Live Code transcripts', () => {
  it('only offers recovery when a long GPT Live segment closes after final usage', async () => {
    const clock = sinon.useFakeTimers();
    try {
      for (const [provider, final, seconds, expected] of [
        ['openai', true, 1200, true],
        ['azure', true, 1100, true],
        ['openai', false, 1200, false],
        ['azure', true, 5, false],
        ['meta', true, 1200, false],
      ] as const) {
        let emit!: (event: VoiceProviderEvent) => void;
        const transport = {
          connect(_: unknown, receive: typeof emit) {
            emit = receive;
            return { close: sinon.stub().resolves(), appendAudio: sinon.spy() };
          },
        };
        const catalog = { resolveLive: () => ({ provider: transport }) } as unknown as VoiceModelCatalogService;
        const model = { provider, providerModel: 'test' } as VoiceModel;
        const sink = {
          ready: sinon.spy(),
          sound: sinon.spy(),
          transcript: sinon.spy(),
          interrupt: sinon.spy(),
          end: sinon.spy(),
          transportLost: sinon.spy(),
        };
        const connection = liveConnection(catalog, model, 'voice', 'instructions', sink);
        try {
          emit({ type: 'ready', providerSessionId: 'id', model: 'test', sampleRate: 24000, voice: 'test' });
          await clock.tickAsync(seconds * 1000);
          emit({ type: 'usage', final, seconds });
          emit({ type: 'closed' });
          assert.equal(sink.transportLost.calledOnce, expected);
          assert.equal(sink.end.calledOnce, !expected);
          sinon.assert.notCalled(sink.transcript);
        } finally {
          connection.close();
        }
      }
    } finally {
      clock.restore();
    }
  });

  it('hints once when Muse misses sustained speech after idle, without resending or guessing an answer', async () => {
    const clock = sinon.useFakeTimers();
    let cursor = 4;
    const sink = {
      ready: sinon.spy(),
      sound: sinon.spy(),
      transcript: sinon.spy(),
      interrupt: sinon.spy(),
      end: sinon.spy(),
      missedSpeech: sinon.spy(),
      questionCursor: () => cursor,
    };
    let emit!: (event: VoiceProviderEvent) => void;
    const transport = { appendAudio: sinon.spy(), close: sinon.stub().resolves() };
    const provider = {
      connect(_: unknown, receive: typeof emit) {
        emit = receive;
        return transport;
      },
    };
    const catalog = { resolveLive: () => ({ provider }) } as unknown as VoiceModelCatalogService;
    const model = { provider: 'meta', providerModel: 'test' } as VoiceModel;
    const connection = liveConnection(catalog, model, 'voice', 'instructions', sink);
    const voiced = Buffer.alloc(4800, 12);
    const speak = () => {
      for (let i = 0; i < 4; i++) connection.write(voiced);
    };

    try {
      await clock.tickAsync(90_000);
      connection.write(voiced);
      connection.write(Buffer.alloc(4800));
      await clock.tickAsync(70_000);
      sinon.assert.notCalled(sink.missedSpeech);

      speak();
      await clock.tickAsync(7999);
      sinon.assert.notCalled(sink.missedSpeech);
      await clock.tickAsync(1);
      sinon.assert.calledOnce(sink.missedSpeech);
      sinon.assert.callCount(transport.appendAudio, 6);
      sinon.assert.notCalled(sink.transcript);

      await clock.tickAsync(90_000);
      speak();
      cursor++;
      await clock.tickAsync(90_000);
      speak();
      emit({ type: 'interrupted' });
      await clock.tickAsync(90_000);
      speak();
      connection.close();
      await clock.tickAsync(90_000);
      sinon.assert.calledOnce(sink.missedSpeech);
      sinon.assert.notCalled(sink.transcript);
    } finally {
      connection.close();
      clock.restore();
    }
  });

  it('holds input until media readiness and never treats a provider callback as a command', async () => {
    const clock = sinon.useFakeTimers();
    const sink = {
      ready: sinon.spy(),
      sound: sinon.spy(),
      transcript: sinon.spy(),
      interrupt: sinon.spy(),
      end: sinon.spy(),
    };
    let emit!: (event: VoiceProviderEvent) => void;
    const transport = { appendContext: sinon.spy(), close: sinon.stub().resolves() };
    let signalReady!: () => void;
    const ready = new Promise<void>((resolve) => {
      signalReady = resolve;
    });
    const media = {
      ready: sinon.stub().returns(ready),
      close: sinon.stub().resolves(),
      session: {},
    } as unknown as ManagedCall;
    const provider = {
      connect(_: unknown, receive: typeof emit) {
        emit = receive;
        return transport;
      },
    };
    const catalog = { resolveLive: () => ({ provider }) } as unknown as VoiceModelCatalogService;
    const model = { provider: 'google', providerModel: 'test' } as VoiceModel;
    const connection = liveConnection(catalog, model, 'voice', 'instructions', sink, media);
    try {
      emit({
        type: 'ready',
        providerSessionId: 'upstream',
        model: 'test',
        sampleRate: 24000,
        voice: 'voice',
      });
      sinon.assert.notCalled(sink.ready);
      signalReady();
      await clock.tickAsync(0);
      sinon.assert.calledOnce(sink.ready);
      emit({ type: 'delegation', id: 'remote', offsetMs: 2 });
      emit({ type: 'error', code: 'update', message: 'Retry', fatal: false });
      await clock.tickAsync(5000);
      sinon.assert.notCalled(sink.transcript);
      sinon.assert.notCalled(sink.end);
      connection.notify?.('Ready for review');
      assert.equal(transport.appendContext.firstCall.args[2], 'remote');
      connection.notify?.('One file');
      assert.equal(transport.appendContext.secondCall.args[2], null);
      emit({
        type: 'transcript',
        speaker: 'user',
        text: 'Code task, edit',
        id: 'partial',
        startMs: 0,
        endMs: 1,
      });
      connection.close();
      connection.close();
      await clock.tickAsync(5000);
      sinon.assert.calledOnceWithExactly(sink.transcript, 'user', 'Code task, edit', {
        at: 0,
        archiveOnly: true,
      });
      sinon.assert.calledOnce(transport.close);
      assert.equal((media.close as sinon.SinonStub).callCount, 1);
    } finally {
      clock.restore();
    }
  });

  it('keeps a Google phrase intact when playback continues across a caption delay', () => {
    const clock = sinon.useFakeTimers();
    const transcript = sinon.spy();
    let emit!: (event: VoiceProviderEvent) => void;
    const provider = {
      connect(_: unknown, receive: typeof emit) {
        emit = receive;
        return { close: async () => {} };
      },
    };
    const catalog = { resolveLive: () => ({ provider }) } as unknown as VoiceModelCatalogService;
    const connection = liveConnection(
      catalog,
      { provider: 'google' } as VoiceModel,
      'voice',
      'instructions',
      {
        ready: sinon.spy(),
        sound: sinon.spy(),
        interrupt: sinon.spy(),
        end: sinon.spy(),
        transcript,
      },
    );
    const say = (text: string) =>
      emit({ type: 'transcript', speaker: 'assistant', text, id: 'part', startMs: 0, endMs: 100 });
    try {
      say('Coding task started. You can hang');
      for (let n = 0; n < 45; n++) {
        clock.tick(100);
        emit({ type: 'audio', pcm: Buffer.from([21, 34]) });
      }
      sinon.assert.notCalled(transcript);
      say(' up and it will continue.');
      for (let n = 0; n < 22; n++) {
        clock.tick(100);
        emit({ type: 'audio', pcm: Buffer.alloc(8) });
      }
      sinon.assert.calledOnceWithExactly(
        transcript,
        'assistant',
        'Coding task started. You can hang up and it will continue.',
      );
    } finally {
      connection.close();
      clock.restore();
    }
  });

  it('delivers each speaker independently while the audio stream continues', () => {
    const clock = sinon.useFakeTimers();
    const transcript = sinon.spy();
    let emit!: (event: VoiceProviderEvent) => void;
    const provider = {
      connect(_: unknown, receive: typeof emit) {
        emit = receive;
        return { close: async () => {} };
      },
    };
    const catalog = { resolveLive: () => ({ provider }) } as unknown as VoiceModelCatalogService;
    const model = { providerModel: 'model' } as VoiceModel;
    const connection = liveConnection(catalog, model, 'voice', 'instructions', {
      ready: sinon.spy(),
      sound: sinon.spy(),
      transcript,
      interrupt: sinon.spy(),
      end: sinon.spy(),
    });

    function caption(speaker: 'user' | 'assistant', text: string) {
      emit({ type: 'transcript', id: 'fragment', startMs: 0, endMs: 1, speaker, text });
    }

    try {
      caption('user', 'Code task,');
      clock.tick(700);
      caption('user', ' read the file.');
      for (let step = 0; step < 68; step++) {
        clock.tick(100);
        if (step === 23) {
          sinon.assert.notCalled(transcript);
          caption('user', ' Leave files unchanged.');
        }
        if (step === 57) caption('assistant', 'Working.');
        emit({ type: 'audio', pcm: Buffer.alloc(4800) });
      }
      sinon.assert.calledOnceWithExactly(
        transcript,
        'user',
        'Code task, read the file. Leave files unchanged.',
        { at: 0, archiveOnly: false },
      );
      clock.tick(900);
      sinon.assert.calledTwice(transcript);
      assert.deepEqual(transcript.secondCall.args, ['assistant', 'Working.']);

      caption('assistant', 'Partial reply');
      emit({ type: 'interrupted' });
      connection.close();
      clock.tick(5000);
      sinon.assert.calledTwice(transcript);
    } finally {
      clock.restore();
    }
  });
});
