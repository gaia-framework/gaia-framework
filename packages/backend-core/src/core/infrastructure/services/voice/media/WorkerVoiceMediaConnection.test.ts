import { flushLatencyDiagnostics, type LatencyLogger } from '../../../../../shared/utils/diagnostics/LatencyDiagnostics.js';
import assert from 'node:assert/strict';
import sinon from 'sinon';
import { WorkerVoiceMediaConnection } from './WorkerVoiceMediaConnection.js';
import { VoiceRecordingWriter } from '../recordings/VoiceRecordingWriter.js';
import { TimedVoiceArchive } from '../recordings/TimedVoiceArchive.js';
import { VoiceMessageClipCoordinator } from '../../../../application/services/voice/recordings/VoiceMessageClipCoordinator.js';
import { LiveKitVoiceGrants } from './LiveKitVoiceGrants.js';
import type { VoiceSessionRecord } from '../../../../domain/models/voice/VoiceSession.js';
import type { VoiceProviderConnection, VoiceProviderEvent, VoiceProviderStart } from '../../../../domain/ports/speech/VoiceProvider.js';
import type { VoiceRoomDiagnostic, VoiceRoomEngineEvents, VoiceRoomEngine } from '../../../../domain/ports/speech/VoiceRoomEngine.js';

describe('Worker media ownership and recording clocks', () => {
  const sandbox = sinon.createSandbox();

  afterEach(() => sandbox.restore());

  const record: VoiceSessionRecord = {
    sessionId: 'call',
    userId: 'owner',
    conversationId: 'chat',
    epoch: 2,
    generation: 3,
    mediaGeneration: 4,
    clientTransport: 'websocket',
    modelId: 'openai:gpt-live-1.1',
    voice: 'marin',
    status: 'active',
    contextRevision: 0,
    startedAt: 0,
    updatedAt: 0,
    ownerId: 'api',
    leaseExpiresAt: 10000,
    recordingStatus: 'off',
    usageComplete: false
  };
  const ready: VoiceProviderEvent = {
    type: 'ready',
    providerSessionId: 'provider',
    model: 'gpt-live-1.1',
    voice: 'marin',
    sampleRate: 24000
  };

  function fixture() {
    const fullCall = sandbox.createStubInstance(VoiceRecordingWriter);
    fullCall.close.resolves();
    const archive = sandbox.createStubInstance(TimedVoiceArchive);
    archive.close.resolves();
    const clips = sandbox.createStubInstance(VoiceMessageClipCoordinator);
    clips.close.resolves();
    const provider: VoiceProviderConnection = {
      appendAudio: sandbox.stub(),
      appendContext: sandbox.stub(),
      setMicrophoneMuted: sandbox.stub(),
      close: sandbox.stub().resolves()
    };
    let emit!: (event: VoiceProviderEvent) => void;
    const factory = sandbox.spy((_input: VoiceProviderStart, sink: (event: VoiceProviderEvent) => void) => {
      emit = sink;

      return provider;
    });
    const receive = sandbox.spy();
    const abort = new AbortController();
    const input: VoiceProviderStart = {
      model: 'gpt-live-1.1',
      voice: 'marin',
      instructions: '',
      history: [],
      signal: abort.signal
    };
    const bundle = {
      fullCall,
      archive,
      clips,
      recoverCaptions: sandbox.stub().resolves(),
      beginFinalization: sandbox.stub().resolves()
    };

    return {
      fullCall,
      archive,
      clips,
      provider,
      factory,
      receive,
      abort,
      input,
      bundle,
      emit: (event: VoiceProviderEvent) => emit(event)
    };
  }

  it('summarizes reflected ingress and malformed reflection independently of source commits', async () => {
    const previous = process.env.GAIA_LATENCY_DIAGNOSTICS;

    process.env.GAIA_LATENCY_DIAGNOSTICS = 'true';

    const logs: Array<Record<string, unknown>> = [];
    const clock = sandbox.stub(performance, 'now').returns(0);
    const f = fixture();
    const connection = new WorkerVoiceMediaConnection(record, f.input, f.bundle, f.factory, f.receive, undefined,
      { info: (_message, fields) => logs.push(fields as Record<string, unknown>) });

    try {
      f.emit({
        type: 'archive_audio',
        pcm: new Uint8Array(4800),
        startMs: 1000,
        endMs: 1100
      });
      f.emit({
        type: 'archive_audio',
        pcm: new Uint8Array(4800),
        startMs: 1300,
        endMs: 1400
      });
      f.emit({
        type: 'archive_state',
        status: 'interrupted',
        reason: 'invalid_reflected_audio'
      });
      flushLatencyDiagnostics();

      assert.equal(logs.filter(log => log.stage === 'voice.source.provider_ingress').length, 0);

      clock.returns(5000);
      f.emit({
        type: 'archive_audio',
        pcm: new Uint8Array(4800),
        startMs: 1100,
        endMs: 1200
      });
      flushLatencyDiagnostics();

      assert.equal(logs.filter(log => log.stage === 'voice.source.provider_ingress').length, 1);

      await connection.close();
      flushLatencyDiagnostics();

      const summaries = logs.filter(log => log.stage === 'voice.source.provider_ingress');

      assert.equal(summaries.length, 2);
      assert.equal(summaries[0].trackedGapSamples, 2400);
      assert.equal(summaries[0].invalidReflectedAudio, 1);
      assert.equal(summaries[0].generation, 4);
      sinon.assert.calledThrice(f.archive.append);

      assert(f.receive.args.some(([event]) => event.type === 'archive_state'));
    }
    finally {
      if (previous === undefined)
        delete process.env.GAIA_LATENCY_DIAGNOSTICS;
      else
        process.env.GAIA_LATENCY_DIAGNOSTICS = previous;
    }
  });

  it('keeps forwarding, mute and archival outcomes identical with diagnostics enabled or disabled', async () => {
    const previous = process.env.GAIA_LATENCY_DIAGNOSTICS;
    const results = [];

    try {
      for (const enabled of [false, true]) {
        process.env.GAIA_LATENCY_DIAGNOSTICS = String(enabled);
        const f = fixture();
        const pcm = Uint8Array.of(100, 0);
        const connection = new WorkerVoiceMediaConnection(record, f.input, f.bundle, f.factory, f.receive, undefined,
          {
            info: () => {
              throw new Error('diagnostic sink unavailable');
            }
          });
        f.emit(ready);

        for (let frame = 0; frame < 1000; frame++) {
          if (frame === 300 || frame === 600) {
            connection.setMicrophoneMuted(frame === 300, 'mute');
            connection.media.output(frame === 300);
          }

          connection.appendAudio(pcm);
          f.emit({ type: 'audio', pcm });
        }

        await connection.close();

        flushLatencyDiagnostics();
        results.push({
          forwarded: (f.provider.appendAudio as sinon.SinonStub).callCount,
          output: f.receive.args.filter(([event]) => event.type === 'audio').length,
          archive: f.fullCall.append.callCount,
          unchangedBytes: (f.provider.appendAudio as sinon.SinonStub).args.every(([data]) => data === pcm)
        });
      }

      assert.deepEqual(results[0], results[1]);
      assert.equal(results[0].forwarded, 700);
      assert.equal(results[0].output, 700);

      assert(results[0].unchangedBytes);
    } finally {
      if (previous === undefined)
        delete process.env.GAIA_LATENCY_DIAGNOSTICS; else
        process.env.GAIA_LATENCY_DIAGNOSTICS = previous;
    }
  });

  it('attributes provider close, archive drain and clip finalization without overlapping their durations', async () => {
    const previous = process.env.GAIA_LATENCY_DIAGNOSTICS;
    process.env.GAIA_LATENCY_DIAGNOSTICS = 'true';
    const clock = sandbox.useFakeTimers();
    const f = fixture();
    const info = sandbox.spy();

    const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

    (f.provider.close as sinon.SinonStub).callsFake(() => delay(20));
    f.archive.close.callsFake(() => delay(30));
    f.bundle.recoverCaptions.callsFake(() => delay(10));
    f.clips.close.callsFake(() => delay(40));

    try {
      const connection = new WorkerVoiceMediaConnection(record, f.input, f.bundle, f.factory, f.receive, undefined, { info });
      f.emit(ready);
      const closing = connection.close();

      await clock.tickAsync(200);
      await closing;

      flushLatencyDiagnostics();
      const stages = info.args.map(([, fields]) => fields).filter(fields => fields.stage.startsWith('voice.media.finalize.')
        && fields.phase === 'finished');

      assert.deepEqual(
        stages.map(fields => fields.stage),
        [
          'ownership',
          'provider_close',
          'room_close',
          'archive_close',
          'recover_captions',
          'clips_close',
          'full_call_close'
        ].map(stage => `voice.media.finalize.${stage}`)
      );

      for (const [stage, ms] of [['provider_close', 20], ['archive_close', 30], ['recover_captions', 10], ['clips_close', 40]] as const) {
        const observation = stages.find(fields => fields.stage === `voice.media.finalize.${stage}`);

        assert.equal(observation.elapsedMs, ms);
        assert.equal(observation.outcome, 'completed');
        assert.equal(observation.sessionId, record.sessionId);
        assert.equal(observation.epoch, record.epoch);
      }

      sinon.assert.callOrder(
        f.provider.close as sinon.SinonStub,
        f.archive.close,
        f.bundle.recoverCaptions,
        f.clips.close,
        f.fullCall.close
      );
    } finally {
      if (previous === undefined)
        delete process.env.GAIA_LATENCY_DIAGNOSTICS; else
        process.env.GAIA_LATENCY_DIAGNOSTICS = previous;
    }
  });

  it('permits per-clip final readiness only after a successful producer and archive drain', async () => {
    const f = fixture();
    const connection = new WorkerVoiceMediaConnection(record, f.input, f.bundle, f.factory, f.receive);
    f.emit(ready);
    await connection.close();
    sinon.assert.calledOnceWithExactly(f.clips.close, { sourcesDrained: true });
  });

  for (const stage of ['provider', 'archive', 'captions'] as const)
    it('keeps the global replay gate when ' + stage + ' drain fails', async () => {
      const f = fixture();
      const operation = stage === 'provider' ? f.provider.close as sinon.SinonStub
        : stage === 'archive' ? f.archive.close : f.bundle.recoverCaptions;
      operation.rejects(new Error('Synthetic drain failure'));
      const connection = new WorkerVoiceMediaConnection(record, f.input, f.bundle, f.factory, f.receive);
      f.emit(ready);
      await assert.rejects(connection.close(), AggregateError);
      sinon.assert.calledOnceWithExactly(f.clips.close, { sourcesDrained: false });
    });

  it('reports provider readiness as the unmet condition without changing the public error code', async () => {
    const clock = sandbox.useFakeTimers();
    const f = fixture();
    const connection = new WorkerVoiceMediaConnection(record, f.input, f.bundle, f.factory, f.receive);

    await clock.tickAsync(35001);

    const error = f.receive.args.map(([event]) => event).find(event => event.type === 'error');

    assert.equal(error.code, 'voice_media_readiness_timeout');
    assert.equal(error.diagnostic.stage, 'provider_startup');

    await connection.close();
  });

  it('separates archival/provider ranges from primary full-call time and gates microphone/output locally', async () => {
    const f = fixture();
    const connection = new WorkerVoiceMediaConnection(record, f.input, f.bundle, f.factory, f.receive);
    const pcm = Uint8Array.of(100, 0);

    try {
      connection.appendAudio(pcm);

      sinon.assert.notCalled(f.provider.appendAudio as sinon.SinonStub);

      f.emit(ready);
      connection.appendAudio(pcm);

      sinon.assert.calledOnceWithExactly(f.provider.appendAudio as sinon.SinonStub, pcm);

      connection.setMicrophoneMuted(true, 'mute');
      connection.appendAudio(pcm);

      sinon.assert.calledOnce(f.provider.appendAudio as sinon.SinonStub);

      f.emit({
        type: 'archive_audio',
        pcm,
        startMs: 1234,
        endMs: 1234 + 1 / 24
      });

      sinon.assert.calledOnceWithExactly(f.archive.append, pcm, 1234, 1234 + 1 / 24);

      connection.media.output(true);
      f.emit({ type: 'audio', pcm });
      assert(!f.receive.args.some(([event]) => event.type === 'audio'));
      assert(f.fullCall.append.args.some(([track]) => track === 'output'));
      assert(f.fullCall.append.args.every(([, , time]) => time < 1234));
      connection.media.output(false);
      f.emit({ type: 'audio', pcm });

      assert.equal(f.receive.args.filter(([event]) => event.type === 'audio').length, 1);
    } finally {
      await connection.close();
    }

    sinon.assert.calledOnce(f.provider.close as sinon.SinonStub);

    f.emit({ type: 'audio', pcm });

    assert.equal(f.receive.args.filter(([event]) => event.type === 'audio').length, 1);
  });

  it('observes one non-silent provider frame per receipt even while output is muted', async () => {
    const f = fixture();
    const connection = new WorkerVoiceMediaConnection(record, f.input, f.bundle, f.factory, f.receive);

    try {
      f.emit(ready);
      connection.media.output(true);
      connection.appendContext('thinking', 'quiet typed context', null, 'typed');
      connection.appendContext('commentary', 'Image received', null, 'image-receipt:one');
      f.emit({ type: 'audio', pcm: Uint8Array.of(0, 0) });

      assert.equal(f.receive.args.filter(([event]) => event.type === 'receipt_audio').length, 0);

      f.emit({ type: 'audio', pcm: Uint8Array.of(1, 0) });
      f.emit({ type: 'audio', pcm: Uint8Array.of(2, 0) });
      const observations = f.receive.args.map(([event]) => event).filter(event => event.type === 'receipt_audio');

      assert.equal(observations.length, 1);
      assert.equal(observations[0].commandId, 'image-receipt:one');

      assert(Number.isFinite(observations[0].receivedAt));

      assert.equal(f.receive.args.filter(([event]) => event.type === 'audio').length, 0);
      sinon.assert.calledTwice(f.provider.appendContext as sinon.SinonStub);
    } finally {
      await connection.close();
    }
  });

  function roomFixture(f: ReturnType<typeof fixture>) {
    const grants = sandbox.createStubInstance(LiveKitVoiceGrants);
    const binding = {
      room: 'room',
      mediaGeneration: 4,
      microphoneIdentity: 'caller',
      assistantIdentity: 'assistant',
      microphoneTrack: 'microphone',
      assistantTrack: 'assistant'
    };
    grants.admit.resolves({
      binding,
      workerToken: 'worker-token',
      client: {
        transport: 'webrtc',
        mediaGeneration: 4,
        url: 'ws://localhost',
        token: 'client-token',
        room: 'room',
        identity: 'caller',
        assistantIdentity: 'assistant',
        assistantTrack: 'assistant',
        microphoneTrack: 'microphone'
      }
    });
    grants.retire.resolves();
    let events!: VoiceRoomEngineEvents;
    const engine: VoiceRoomEngine = {
      connect: sandbox.stub().callsFake(async () => {
        events.state('connected');

        return { roomSid: 'room-sid', trackSid: 'track' };
      }),
      setMicrophoneMuted: sandbox.stub(),
      setOutputMuted: sandbox.stub(),
      appendOutput: sandbox.stub(),
      close: sandbox.stub().resolves()
    };
    const room = sandbox.spy((_options, sink: VoiceRoomEngineEvents) => {
      events = sink;

      return engine;
    });

    const create = (logger?: LatencyLogger) => new WorkerVoiceMediaConnection({
      ...record,
      clientTransport: 'webrtc'
    }, f.input, f.bundle, f.factory, f.receive, { grants, room }, logger);

    return {
      grants,
      room,
      engine,
      binding,
      create,
      diagnostic: (value: VoiceRoomDiagnostic) => events.diagnostic?.(value),
      audio: (pcm: Uint8Array) => events.audio(pcm),
      state: (state: 'connected' | 'reconnecting') => events.state(state)
    };
  }

  it('requires provider and current-generation app readiness and fences RTC input during room recovery', async () => {
    const f = fixture();
    const r = roomFixture(f);
    const connection = r.create();
    const pcm = Uint8Array.of(4, 0);

    try {
      await new Promise(resolve => setImmediate(resolve));

      f.emit(ready);
      assert(!f.receive.args.some(([event]) => event.type === 'ready'));
      r.audio(pcm);

      sinon.assert.notCalled(f.provider.appendAudio as sinon.SinonStub);
      assert.throws(() => connection.media.ready(3), /Obsolete/);

      connection.media.ready(4);
      r.audio(pcm);

      sinon.assert.calledOnce(f.provider.appendAudio as sinon.SinonStub);
      assert.throws(() => connection.appendAudio(pcm), /RTC track/);

      r.state('reconnecting');
      r.audio(pcm);

      sinon.assert.calledOnce(f.provider.appendAudio as sinon.SinonStub);

      r.state('connected');
      r.audio(pcm);

      sinon.assert.calledTwice(f.provider.appendAudio as sinon.SinonStub);

      r.state('reconnecting');
      r.state('connected');
      const commands = (f.provider.setMicrophoneMuted as sinon.SinonStub).args.map(([, id]) => id);

      assert.equal(
        new Set(commands).size,
        commands.length,
        'Distinct recovery controls cannot be mistaken for duplicate provider commands'
      );
      assert.equal(f.receive.args.filter(([event]) => event.type === 'ready').length, 1);
    } finally {
      await connection.close();
    }

    sinon.assert.calledOnceWithExactly(r.grants.retire, r.binding);
  });

  for (const throwingLogger of [false, true])
    it('keeps room state independent of bounded diagnostic logging; throwing=' + throwingLogger, async () => {
      const previous = process.env.GAIA_LATENCY_DIAGNOSTICS;

      process.env.GAIA_LATENCY_DIAGNOSTICS = 'true';

      const f = fixture();
      const r = roomFixture(f);
      const info = throwingLogger ? sandbox.stub().throws(new Error('PRIVATE_LOGGER_ERROR')) : sandbox.spy();
      const connection = r.create({ info });
      const diagnostic: VoiceRoomDiagnostic = {
        reason: 'transport_reconnecting',
        status: 'transport',
        transportConnected: false,
        microphonePresent: true,
        readerPresent: true,
        participantPresent: true,
        expectedPublicationPresent: true,
        expectedSubscription: true,
        disconnectCode: 7,
        expectedRoomHash: 'a'.repeat(64),
        actualRoomHash: 'b'.repeat(64),
        expectedMicrophoneIdentityHash: 'c'.repeat(64),
        microphoneTrackHash: 'd'.repeat(64),
        expectedLocalParticipantIdentityHash: 'e'.repeat(64),
        actualLocalParticipantIdentityHash: 'f'.repeat(64)
      };

      try {
        await new Promise(resolve => setImmediate(resolve));
        f.emit(ready);
        connection.media.ready(4);

        for (let index = 0; index < 100; index++)
          r.diagnostic({
            ...diagnostic,
            ...{
              token: 'PRIVATE_TOKEN',
              room: 'PRIVATE_ROOM',
              error: 'PRIVATE_ERROR'
            }
          });

        r.state('reconnecting');
        r.audio(Uint8Array.of(4, 0));

        sinon.assert.notCalled(f.provider.appendAudio as sinon.SinonStub);

        r.state('connected');
        r.audio(Uint8Array.of(4, 0));

        sinon.assert.calledOnce(f.provider.appendAudio as sinon.SinonStub);
        assert.equal(f.receive.args.filter(([event]) => event.type === 'ready').length, 1);

        flushLatencyDiagnostics();

        const observations = info.args.map(([, fields]) => fields).filter(fields => fields.stage === 'voice.media.room_state');

        assert.equal(observations.length, 64);

        for (const observation of observations) {
          assert.equal(observation.sessionId, record.sessionId);
          assert.equal(observation.epoch, 2);
          assert.equal(observation.generation, 4);
          assert.equal(observation.reason, 'transport_reconnecting');
          assert.equal(observation.status, 'transport');
          assert.equal(observation.expectedSubscription, true);
          assert.equal(observation.disconnectCode, 7);

          for (const key of ['expectedRoomHash', 'actualRoomHash', 'expectedMicrophoneIdentityHash',
            'microphoneTrackHash', 'expectedLocalParticipantIdentityHash', 'actualLocalParticipantIdentityHash'])
            assert.equal(observation[key], diagnostic[key as keyof VoiceRoomDiagnostic]);

          assert.equal(JSON.stringify(observation).includes('PRIVATE_'), false);
        }
      } finally {
        await connection.close();
        flushLatencyDiagnostics();

        if (previous === undefined)
          delete process.env.GAIA_LATENCY_DIAGNOSTICS; else
          process.env.GAIA_LATENCY_DIAGNOSTICS = previous;
      }
    });

  it('rejects malformed room diagnostics without changing provider or room readiness', async () => {
    const previous = process.env.GAIA_LATENCY_DIAGNOSTICS;

    process.env.GAIA_LATENCY_DIAGNOSTICS = 'true';

    const f = fixture();
    const r = roomFixture(f);
    const info = sandbox.spy();
    const connection = r.create({ info });
    const diagnostic: VoiceRoomDiagnostic = {
      reason: 'input_readiness',
      status: 'subscription',
      transportConnected: true,
      microphonePresent: true,
      readerPresent: true,
      participantPresent: true,
      expectedPublicationPresent: true,
      expectedSubscription: false
    };

    try {
      await new Promise(resolve => setImmediate(resolve));
      r.diagnostic({
        ...diagnostic,
        reason: 'PRIVATE_REASON'
      } as unknown as VoiceRoomDiagnostic);
      r.diagnostic({
        ...diagnostic,
        readerPresent: 'PRIVATE_VALUE'
      } as unknown as VoiceRoomDiagnostic);
      r.diagnostic({
        ...diagnostic,
        disconnectCode: Infinity,
        expectedRoomHash: 'PRIVATE_ROOM',
        actualRoomHash: 'a'.repeat(63),
        expectedMicrophoneIdentityHash: 'a'.repeat(64) + '?',
        microphoneTrackHash: 'A'.repeat(64),
        expectedLocalParticipantIdentityHash: '',
        actualLocalParticipantIdentityHash: 'PRIVATE_IDENTITY'
      });
      f.emit(ready);
      connection.media.ready(4);
      flushLatencyDiagnostics();

      const observations = info.args.map(([, fields]) => fields).filter(fields => fields.stage === 'voice.media.room_state');

      assert.equal(observations.length, 1);
      assert.equal(observations[0].disconnectCode, undefined);

      for (const key of ['expectedRoomHash', 'actualRoomHash', 'expectedMicrophoneIdentityHash',
        'microphoneTrackHash', 'expectedLocalParticipantIdentityHash', 'actualLocalParticipantIdentityHash'])
        assert.equal(observations[0][key], undefined);

      assert.equal(JSON.stringify(observations).includes('PRIVATE_'), false);
      assert.equal(f.receive.args.filter(([event]) => event.type === 'ready').length, 1);
    } finally {
      await connection.close();
      flushLatencyDiagnostics();

      if (previous === undefined)
        delete process.env.GAIA_LATENCY_DIAGNOSTICS; else
        process.env.GAIA_LATENCY_DIAGNOSTICS = previous;
    }
  });

  it('cancellation while room admission is pending cleans the late room without starting a provider', async () => {
    const f = fixture();
    const r = roomFixture(f);
    const admission = await r.grants.admit(4);
    let finish!: (value: typeof admission) => void;
    r.grants.admit.returns(new Promise(resolve => {
      finish = resolve;
    }));
    const connection = r.create();
    const closing = connection.close();

    await Promise.resolve();

    finish(admission);

    await closing;

    sinon.assert.notCalled(f.factory);
    sinon.assert.notCalled(r.room);
    sinon.assert.calledOnceWithExactly(r.grants.retire, r.binding);
  });

  it('releases all media and finalizers even when a provider close fails', async () => {
    const f = fixture();
    (f.provider.close as sinon.SinonStub).rejects(new Error('provider disconnected'));
    const connection = new WorkerVoiceMediaConnection(record, f.input, f.bundle, f.factory, f.receive);

    await assert.rejects(connection.close(), AggregateError);
    sinon.assert.calledOnce(f.archive.close);
    sinon.assert.calledOnce(f.clips.close);
    sinon.assert.calledOnce(f.fullCall.close);
    assert.equal(f.input.signal.aborted, false, 'Media cleanup does not cancel the API task owner');
  });
});
