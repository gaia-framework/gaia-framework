import assert from 'node:assert/strict';
import sinon from 'sinon';
import WebSocket from 'ws';
import {
  MediaAdmissionSchema,
  VoiceMediaWorkerSession,
  type MediaAdmission,
} from './VoiceMediaWorkerSession.js';

describe('Voice media lease observations', () => {
  const sandbox = sinon.createSandbox();

  afterEach(() => sandbox.restore());

  const admission: MediaAdmission = {
    version: 1,
    type: 'start',
    sessionId: 'session',
    userId: 'owner',
    ownerId: 'worker',
    generation: 1,
    mediaGeneration: 1,
    epoch: 1,
    transport: 'websocket',
    model: 'gpt-live-1.1',
    voice: 'marin',
    history: [],
    instructions: 'private',
  };

  it('admits Muse with either delegation mode and rejects unknown voice models', () => {
    const muse = {
      ...admission,
      sessionId: 'ef4dbba3-4427-4866-aa7d-e7d465da2328',
      model: 'muse-realtime-voice-1.0',
      voice: 'jade',
    };
    const responsesPlan = { model: 'muse-ember-1.1', instructions: '', functions: [] };

    assert.deepEqual(MediaAdmissionSchema.parse(muse), muse);
    assert.deepEqual(MediaAdmissionSchema.parse({ ...muse, responsesPlan }).responsesPlan, responsesPlan);
    assert.equal(MediaAdmissionSchema.safeParse({ ...muse, model: 'muse-unknown' }).success, false);
  });

  it('passes Code playback pacing to the provider only when requested by the gateway', async () => {
    const duplex = {
      ...admission,
      sessionId: 'ef4dbba3-4427-4866-aa7d-e7d465da2328',
      model: 'gemini-live-duplex-1',
      voice: 'Fola',
    };

    for (const flag of [undefined, true]) {
      const start = MediaAdmissionSchema.parse({ ...duplex, clientPacedAudio: flag });
      const worker = new VoiceMediaWorkerSession(
        start,
        sandbox.createStubInstance(WebSocket),
        sandbox.createStubInstance(WebSocket),
        sandbox.stub(),
        sandbox.stub(),
      );
      try {
        await worker.start((input) => {
          assert.equal(input.clientPacedAudio, flag);
          return {
            close: sandbox.stub().resolves(),
            appendContext: sandbox.stub(),
            appendAudio: sandbox.stub(),
            setMicrophoneMuted: sandbox.stub(),
          };
        });
      } finally {
        await worker.close();
      }
    }
  });

  it('sheds intermediate captions under pressure while still delivering clears and final words', async () => {
    const control = sandbox.createStubInstance(WebSocket);
    const audio = sandbox.createStubInstance(WebSocket);
    let queued = 0;
    Object.defineProperties(control, {
      readyState: { value: WebSocket.OPEN },
      bufferedAmount: { get: () => queued },
    });
    const worker = new VoiceMediaWorkerSession(admission, control, audio, sandbox.stub(), sandbox.stub());
    const draft = { type: 'caption_preview', speaker: 'user', text: 'One', id: 'draft' } as const;
    const final = {
      type: 'transcript',
      speaker: 'user',
      text: 'One more.',
      id: 'final',
      startMs: 0,
      endMs: 650,
    } as const;

    try {
      await worker.start((_, receive) => {
        receive(draft);
        queued = 16384;
        receive({ ...draft, text: 'One more' });
        receive({ ...draft, text: '' });
        receive(final);

        return {
          close: sandbox.stub().resolves(),
          appendContext: sandbox.stub(),
          appendAudio: sandbox.stub(),
          setMicrophoneMuted: sandbox.stub(),
        };
      });

      assert.deepEqual(
        control.send.args.map(([data]) => JSON.parse(String(data)).event),
        [draft, { ...draft, text: '' }, final],
      );
    } finally {
      await worker.close();
    }
  });

  for (const outcome of ['denied', 'error'] as const) {
    it('ignores a late lease ' + outcome + ' after a normal hang-up', async () => {
      const clock = sandbox.useFakeTimers();
      const observe = sandbox.stub();
      const authorize = sandbox.stub().callsFake(
        () =>
          new Promise<boolean>((resolve, reject) => {
            setTimeout(() => (outcome === 'error' ? reject(new Error('late')) : resolve(false)), 500);
          }),
      );
      const worker = new VoiceMediaWorkerSession(
        admission,
        sandbox.createStubInstance(WebSocket),
        sandbox.createStubInstance(WebSocket),
        authorize,
        sandbox.stub(),
        undefined,
        observe,
      );
      await clock.tickAsync(4001);
      sinon.assert.calledOnce(authorize);
      await worker.close();
      await clock.tickAsync(1000);
      sinon.assert.notCalled(observe);
      assert.equal(clock.countTimers(), 0);
    });
  }

  for (const outcome of ['timeout', 'denied', 'error'] as const) {
    it('observes ' + outcome + ' without renewing or retiring the channel twice', async () => {
      const clock = sandbox.useFakeTimers();
      const control = sandbox.createStubInstance(WebSocket);
      const audio = sandbox.createStubInstance(WebSocket);
      const authorize = sandbox.stub().resolves(outcome === 'timeout');
      const retired = sandbox.stub();
      const observe = sandbox.stub();

      if (outcome === 'error') authorize.rejects(new Error('private'));

      const worker = new VoiceMediaWorkerSession(
        admission,
        control,
        audio,
        authorize,
        retired,
        undefined,
        observe,
      );
      await clock.tickAsync(3999);
      sinon.assert.notCalled(retired);
      await clock.tickAsync(1);
      if (outcome === 'timeout') {
        await clock.tickAsync(2000);
        sinon.assert.notCalled(retired);
        await clock.tickAsync(1000);
      }

      sinon.assert.calledOnce(retired);
      await worker.close();
      sinon.assert.calledOnce(authorize);
      sinon.assert.calledOnceWithExactly(observe, 'voice.worker.lease', sinon.match({ status: outcome }));
      assert.doesNotMatch(JSON.stringify(observe.args), /private|sessionId|userId/);
      sinon.assert.calledOnce(control.close);
      sinon.assert.calledOnce(audio.close);
      assert.equal(clock.countTimers(), 0);
    });
  }
});
