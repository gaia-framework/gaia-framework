import { flushLatencyDiagnostics } from '../../../../../shared/utils/diagnostics/LatencyDiagnostics.js';
import { WinstonLoggerService } from '../../../../infrastructure/services/logging/WinstonLoggerService.js';
import assert from 'node:assert/strict';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { OpenAILiveProvider } from '../../../../infrastructure/ai/llm/providers/openai/live/OpenAILiveProvider.js';
import { OpenAILiveConnection } from '../../../../infrastructure/ai/llm/providers/openai/live/OpenAILiveConnection.js';
import { KnexVoiceSessionRepository } from '../../../../infrastructure/persistence/repositories/voice/KnexVoiceSessionRepository.js';
import { VoiceTranscriptService } from '../intake/VoiceTranscriptService.js';
import { VoiceInputService } from '../intake/VoiceInputService.js';
import { VoiceDelegationCoordinator } from '../tasks/VoiceDelegationCoordinator.js';
import { ActiveVoiceSession } from './ActiveVoiceSession.js';
import type { VoiceSessionRecord } from '../../../../domain/models/voice/VoiceSession.js';
import type { VoiceProviderEvent } from '../../../../domain/ports/speech/VoiceProvider.js';
import type { VoiceRecordingUpdate } from '../../../../domain/ports/speech/VoiceRecordingService.js';
import type { VoiceSessionEvent } from './VoiceSessionContract.js';

describe('Active Live session teardown', () => {
  const sandbox = sinon.createSandbox();

  afterEach(() => {
    flushLatencyDiagnostics();
    sandbox.restore();
  });

  const tick = () => new Promise(resolve => setImmediate(resolve));

  it('records recoverable media loss and a second epoch without exposing content or declaring partial usage complete', async () => {
    const first = await fixture();
    first.emit({ type: 'usage', seconds: 14, final: false });
    first.emit({ type: 'error', code: 'live_media_disconnected', fatal: true, recoverable: true, message: 'private-message' });
    await first.session.closingCompletion;
    const next = await fixture(true, 'websocket', 2);
    next.session.identity.usageByEpoch = first.session.identity.usageByEpoch;
    next.emit({ type: 'usage', seconds: 4, final: true });
    await next.session.close(false, 'end_call');
    flushLatencyDiagnostics();

    const observations = [first, next].flatMap(f => [...f.logger.info.args, ...f.logger.warn.args].map(([, data]) => data))
      .filter(row => row?.stage?.startsWith('voice.connection.'));
    assert.deepEqual(observations.map(row => row.stage), [
      'voice.connection.ready', 'voice.connection.closing', 'voice.connection.closed',
      'voice.connection.ready', 'voice.connection.closed'
    ]);
    assert.equal(observations[1].reason, 'live_media_disconnected');
    const error = first.logger.warn.args.find(([, data]) => data?.stage === 'voice.provider.error');
    assert.equal(error?.[1].reason, 'live_media_disconnected');
    assert.equal(error?.[1].recoverable, true);
    assert.doesNotMatch(JSON.stringify(error), /private-message|sessionId|providerSessionId/);
    assert(observations[1].leaseRemainingMs > 0);
    assert.equal(observations[2].epochUsageComplete, false);
    assert.equal(observations[3].recovered, true);
    assert.equal(observations[3].epoch, 2);
    assert.equal(observations[4].epochUsageComplete, true);
    assert.equal(observations[4].usageComplete, false);
    assert.equal(observations[4].finalizationComplete, true);
    assert.match(observations[0].sessionHash, /^[a-f0-9]{64}$/);
    assert.equal(new Set(observations.map(row => row.sessionHash)).size, 1);
    assert.doesNotMatch(JSON.stringify(observations), /private-message|sessionId|conversationId|userId|providerSessionId/);
  });

  it('keeps unrecognized close reasons out of diagnostics and completes teardown when the logger fails', async () => {
    const f = await fixture();
    f.logger.warn.throws(new Error('logging unavailable'));
    await f.session.close(true, 'secret command content');
    flushLatencyDiagnostics();
    const closing = f.logger.warn.args.find(([, data]) => data?.stage === 'voice.connection.closing');
    assert.equal(closing?.[1].reason, 'other');
    sinon.assert.calledOnce(f.ended);
    assert.equal(f.session.identity.leaseExpiresAt, 0);
  });

  it('records only the lifecycle summaries of healthy calls at info level', async () => {
    const f = await fixture();
    f.emit({ type: 'usage', seconds: 12, final: true });
    await f.session.close(false, 'end_call');
    flushLatencyDiagnostics();
    sinon.assert.notCalled(f.logger.debug);
    sinon.assert.notCalled(f.logger.warn);
    assert.deepEqual(f.logger.info.args.map(([, data]) => data.stage), ['voice.connection.ready', 'voice.connection.closed']);
  });

  async function fixture(autoReady = true, transport?: VoiceSessionRecord['clientTransport'], epoch = 1,
    delegationMode?: VoiceSessionRecord['delegationMode']) {
    const config = sandbox.createStubInstance(ConfigService);
    config.getOptionalBoolean.returns(true);
    config.getOptionalString.returns('fixture');
    const provider = sandbox.createStubInstance(OpenAILiveProvider);
    const sessions = sandbox.createStubInstance(KnexVoiceSessionRepository);
    sessions.update.resolves(true);
    sessions.saveEpoch.resolves();
    const transcripts = sandbox.createStubInstance(VoiceTranscriptService);
    transcripts.persistBatch.resolves();
    const delegations = sandbox.createStubInstance(VoiceDelegationCoordinator);
    const inputs = sandbox.createStubInstance(VoiceInputService);

    delegations.attach.resolves();
    delegations.contextChanged.resolves();
    let emit!: (event: VoiceProviderEvent) => void;
    let recordingChanged!: (event: VoiceRecordingUpdate) => void;
    const upstream = sandbox.createStubInstance(OpenAILiveConnection);
    upstream.close.resolves();
    provider.connect.callsFake((_input, receive) => {
      emit = receive;

      return upstream;
    });
    const recorder = { append: sandbox.stub(), setFullCallEnabled: sandbox.stub(), close: sandbox.stub().resolves() };
    const events: VoiceSessionEvent[] = [];
    const identity: VoiceSessionRecord = {
      sessionId: 'session',
      conversationId: 'conversation',
      userId: 'owner',
      epoch,
      generation: epoch,
      delegationMode,
      clientTransport: transport,
      modelId: 'openai:gpt-live-1.1',
      voice: 'marin',
      status: 'connecting',
      contextRevision: 0,
      ownerId: 'instance',
      leaseExpiresAt: Date.now() + 30_000,
      startedAt: Date.now(),
      updatedAt: Date.now(),
      recordingStatus: 'off',
      usageComplete: false
    };
    const ended = sandbox.stub();
    const logger = sandbox.createStubInstance(WinstonLoggerService);
    logger.isDebugEnabled.returns(false);
    const session = new ActiveVoiceSession(identity, 'connection', new OpenAILiveProvider(config).model(),
      {
        instructions: '',
        history: [],
        signal: new AbortController().signal,
        durationMs: 60_000,
        idleMs: 30_000,
        groupingMs: 1500,
        entryOffset: 0
      }, {
      provider,
      sessions,
      transcripts,
      delegations,
      logger,
      inputs,
      recordings: {
        create: (_record, changed) => {
          recordingChanged = changed;

          return recorder;
        },
        recover: async () => ({ recovered: 0, failed: 0 }),
        drain: async () => {}
      }
    }, event => events.push(event), ended);

    if (autoReady)
      emit({
        type: 'ready',
        model: 'gpt-live-1.1',
        voice: 'marin',
        sampleRate: 24_000,
        providerSessionId: 'provider'
      });

    await tick();

    return {
      session,
      upstream,
      recorder,
      events,
      ended,
      emit,
      recordingChanged,
      sessions,
      transcripts,
      delegations,
      inputs,
      logger
    };
  }

  function userCaption(id = 'spoken'): Extract<VoiceProviderEvent, { type: 'transcript' }> {
    return {
      type: 'transcript',
      id,
      speaker: 'user',
      text: 'Okay',
      startMs: 100,
      endMs: 200
    };
  }

  const handoffClock = () => sandbox.useFakeTimers({ toFake: ['performance', 'setInterval', 'clearInterval'] });

  it('sends draft captions only to this call without storing them or starting work', async () => {
    const s = await fixture(true, 'webrtc');
    const revision = s.session.contextRevision;
    const draft = { id: 'temporary', speaker: 'user', text: 'Yes, approve' } as const;

    try {
      s.emit({ type: 'caption_preview', ...draft });
      s.emit({ type: 'caption_preview', ...draft, text: '' });
      await tick();

      const captions = s.events.filter(e => e.type === 'voice.caption.preview');
      assert.deepEqual(captions.map(e => e.payload), [draft, { ...draft, text: '' }]);
      assert.deepEqual(s.session.entries(), []);
      assert.equal(s.session.contextRevision, revision);
      sinon.assert.notCalled(s.transcripts.persistBatch);
      sinon.assert.notCalled(s.delegations.created);
      sinon.assert.notCalled(s.delegations.contextChanged);

      s.emit({ ...userCaption(), text: 'No, do not approve.' });
      await tick();
      assert.equal(s.session.contextRevision, revision + 1);
      assert.deepEqual(s.session.entries().map(entry => entry.text), ['No, do not approve.']);
      sinon.assert.calledOnce(s.transcripts.persistBatch);
    } finally {
      await s.session.close(false, 'test_cleanup');
    }
  });

  it('quarantines user previews without microphone evidence but still displays assistant drafts', async () => {
    const s = await fixture(true, 'websocket');
    try {
      s.emit({ type: 'caption_preview', speaker: 'user', id: 'draft', text: 'Never captured' });
      s.emit({ type: 'caption_preview', speaker: 'assistant', id: 'reply', text: 'Hello' });
      const captions = s.events.filter(e => e.type === 'voice.caption.preview');
      assert.deepEqual(captions.map(e => e.payload.text), ['Hello']);
      assert.ok(!JSON.stringify(s.logger.warn.args).includes('Never captured'));
    } finally {
      await s.session.close(false, 'test_cleanup');
    }
  });

  for (const scenario of ['unclaimed', 'delegated', 'backend reply', 'reconnect', 'responses'] as const) {
    it(`reports initial handoff state to the speaker only for unclaimed spoken input: ${scenario}`, async () => {
      const clock = handoffClock();
      const s = await fixture(true, 'webrtc', scenario === 'reconnect' ? 2 : 1,
        scenario === 'responses' ? 'responses' : 'client');
      try {
        s.emit(userCaption());
        for (let i = 0; i < 2; i++)
          s.emit({ ...userCaption('reply-' + i), speaker: 'assistant', text: 'Okay.', startMs: 220 + i * 20, endMs: 240 + i * 20 });

        await clock.tickAsync(400);
        if (scenario === 'delegated') s.emit({ type: 'delegation', id: 'provider-task', offsetMs: 205 });
        if (scenario === 'backend reply') s.session.context('commentary', 'A backend question', null, 'question');
        await clock.tickAsync(1_600);

        const updates = s.upstream.appendContext.getCalls().filter(call => call.args[3]?.startsWith('handoff-state:'));
        const unclaimed = scenario === 'unclaimed' || scenario === 'responses';
        assert.equal(updates.length, unclaimed ? 1 : 0);
        if (unclaimed) {
          assert.equal(updates[0].args[0], 'thinking');
          assert.match(updates[0].args[1], /No task has been received/);
          assert.match(updates[0].args[1], /just sent a delegation, wait/);
          assert.match(updates[0].args[1], /missing a necessary detail, ask for it aloud once/);
          assert.equal(updates[0].args[2], null);
          sinon.assert.notCalled(s.delegations.created);
        }
      } finally {
        await s.session.close(true, 'test_cleanup');
      }
    });
  }

  it('uses media time when a tool request caption arrives after its acknowledgment', async () => {
    const clock = handoffClock();
    const s = await fixture(true, 'webrtc');

    try {
      s.emit({ ...userCaption('reply'), speaker: 'assistant', text: 'Sure.', startMs: 300, endMs: 400 });
      sinon.assert.notCalled(s.upstream.appendContext);
      sinon.assert.notCalled(s.delegations.created);

      s.emit({ ...userCaption('request'), text: 'Check the weather in Monroe.' });
      await clock.tickAsync(1_600);
      sinon.assert.calledOnce(s.upstream.appendContext);

      const [kind, content, delegationId] = s.upstream.appendContext.firstCall.args;

      assert.equal(kind, 'thinking');
      assert.match(content, /requires a tool/);
      assert.equal(delegationId, null);

      s.emit({ ...userCaption('later'), speaker: 'assistant', text: 'Okay.', startMs: 450, endMs: 500 });
      sinon.assert.calledOnce(s.upstream.appendContext);
      sinon.assert.notCalled(s.delegations.created);
    } finally {
      await s.session.close(true, 'test_cleanup');
    }
  });

  it('keeps an earlier greeting separate from the first reply to a caller', async () => {
    const clock = handoffClock();
    const s = await fixture(true, 'webrtc');

    try {
      s.emit({ ...userCaption('greeting'), speaker: 'assistant', text: 'Hi.', startMs: 10, endMs: 80 });
      s.emit({ ...userCaption('request'), text: 'Use the calculator.' });
      await clock.tickAsync(1_600);
      sinon.assert.notCalled(s.upstream.appendContext);

      s.emit({ ...userCaption('reply'), speaker: 'assistant', text: 'Sure.', startMs: 300, endMs: 400 });
      await clock.tickAsync(40);
      sinon.assert.calledOnce(s.upstream.appendContext);
      sinon.assert.notCalled(s.delegations.created);
    } finally {
      await s.session.close(true, 'test_cleanup');
    }
  });

  it('honors an actual handoff between an acknowledgment and a late caller caption', async () => {
    const clock = handoffClock();
    const s = await fixture(true, 'webrtc');

    try {
      s.emit({ ...userCaption('reply'), speaker: 'assistant', text: 'Sure.', startMs: 300, endMs: 400 });
      s.emit({ type: 'delegation', id: 'provider-task', offsetMs: 270 });
      s.emit({ ...userCaption('request'), text: 'Use the calculator.' });
      await clock.tickAsync(1_600);

      sinon.assert.notCalled(s.upstream.appendContext);
      sinon.assert.calledOnceWithExactly(s.delegations.created, s.session, 'provider-task', 270);
    } finally {
      await s.session.close(true, 'test_cleanup');
    }
  });

  it('keeps the first handoff reminder available through a backchannel and a paused modifier', async () => {
    const clock = handoffClock();
    const s = await fixture(true, 'webrtc');

    try {
      s.emit({ ...userCaption('order'), text: 'Two tacos.' });
      s.emit({ ...userCaption('backchannel'), speaker: 'assistant', text: 'Got it.', startMs: 200, endMs: 340 });
      await clock.tickAsync(1_300);
      sinon.assert.notCalled(s.upstream.appendContext);

      s.emit({ ...userCaption('modifier'), text: ' One without cheese.', startMs: 1_500, endMs: 2_400 });
      await clock.tickAsync(1_400);
      s.emit({ ...userCaption('echo'), speaker: 'assistant', text: 'Sure.', startMs: 2_400, endMs: 2_700 });
      sinon.assert.notCalled(s.upstream.appendContext);

      await clock.tickAsync(200);
      sinon.assert.calledOnce(s.upstream.appendContext);
      assert.equal(s.upstream.appendContext.firstCall.args[3], 'handoff-state:1');
      await clock.tickAsync(2_000);
      sinon.assert.calledOnce(s.upstream.appendContext);
      sinon.assert.notCalled(s.delegations.created);
    } finally {
      await s.session.close(true, 'test_cleanup');
    }
  });

  it('leaves a healthy session active if the optional reminder cannot be submitted', async () => {
    const clock = handoffClock();
    const s = await fixture(true, 'webrtc');

    try {
      s.emit(userCaption());
      s.emit({ ...userCaption('reply'), speaker: 'assistant', text: 'Sure.', startMs: 300, endMs: 400 });
      s.upstream.appendContext.throws(new Error('Unavailable'));
      await clock.tickAsync(3_200);

      sinon.assert.calledOnce(s.upstream.appendContext);
      assert.equal(s.session.identity.status, 'active');
      sinon.assert.notCalled(s.delegations.created);
    } finally {
      await s.session.close(true, 'test_cleanup');
    }
  });

  function submitSample(s: Awaited<ReturnType<typeof fixture>>, sample: number, sequence = 0): void {
    s.session.audio({
      sequence,
      sampleOffset: sequence,
      capturedAtMs: 0,
      pcm: new Uint8Array([sample, 0])
    });
  }

  it('WS spoken input quarantines a fresh all-zero epoch before canonical intake and logs no text once', async () => {
    const s = await fixture(true, 'websocket', 2);

    try {
      s.emit(userCaption('no-audio'));
      submitSample(s, 0);
      s.emit(userCaption('zero-audio'));
      await tick();

      sinon.assert.notCalled(s.transcripts.persistBatch);
      sinon.assert.notCalled(s.delegations.contextChanged);
      assert.equal(s.session.identity.contextRevision, 0);
      assert.equal(s.session.entries().length, 0);

      assert(!s.events.some(event => event.type === 'conversation.entry.added'));

      sinon.assert.calledOnce(s.logger.warn);
      assert.deepEqual(s.logger.warn.firstCall.args, ['Voice spoken input quarantined', {
        sessionId: 'session',
        epoch: 2,
        generation: 2,
        providerEventId: 'no-audio',
        reason: 'no_nonzero_audio_submitted'
      }]);
    } finally {
      await s.session.close(true, 'test_cleanup');
    }
  });

  it('WS spoken input accepts one nonzero PCM bit and retains delayed speech after mute', async () => {
    const s = await fixture(true, 'websocket');

    try {
      submitSample(s, 1);
      await s.session.command({
        version: 1,
        id: 'mute',
        sessionId: 'session',
        epoch: 1,
        generation: 1,
        type: 'voice.microphone.mute',
        payload: { muted: true }
      });
      submitSample(s, 0, 1);
      s.emit(userCaption());
      await tick();

      sinon.assert.calledOnce(s.transcripts.persistBatch);
      sinon.assert.calledOnce(s.delegations.contextChanged);
      assert.equal(s.session.entries()[0].text, 'Okay');
      sinon.assert.notCalled(s.logger.warn);
    } finally {
      await s.session.close(true, 'test_cleanup');
    }
  });

  it('WS spoken input does not promote post-mute nonzero capture bytes', async () => {
    const s = await fixture(true, 'websocket');

    try {
      await s.session.command({
        version: 1,
        id: 'mute',
        sessionId: 'session',
        epoch: 1,
        generation: 1,
        type: 'voice.microphone.mute',
        payload: { muted: true }
      });
      submitSample(s, 1);

      assert.deepEqual(s.upstream.appendAudio.firstCall.args[0], new Uint8Array(2));

      s.emit(userCaption());
      await tick();

      sinon.assert.notCalled(s.transcripts.persistBatch);
      assert.equal(s.session.identity.contextRevision, 0);
    } finally {
      await s.session.close(true, 'test_cleanup');
    }
  });

  it('WS spoken input allows a synchronous provider caption during nonzero submission', async () => {
    const s = await fixture(true, 'websocket');

    try {
      s.upstream.appendAudio.callsFake(() => s.emit(userCaption()));
      submitSample(s, 1);
      await tick();

      sinon.assert.calledOnce(s.transcripts.persistBatch);
      assert.equal(s.session.entries()[0].text, 'Okay');
      sinon.assert.notCalled(s.logger.warn);
    } finally {
      await s.session.close(true, 'test_cleanup');
    }
  });

  it('WS spoken input does not retain eligibility after a failed nonzero submission', async () => {
    const s = await fixture(true, 'websocket');

    try {
      s.upstream.appendAudio.throws(new Error('submit failed'));

      assert.throws(() => submitSample(s, 1), /submit failed/);

      s.emit(userCaption());
      await tick();

      sinon.assert.notCalled(s.transcripts.persistBatch);
      sinon.assert.calledOnce(s.logger.warn);

      s.upstream.appendAudio.resetBehavior();
      submitSample(s, 1, 1);
      s.emit(userCaption('accepted'));
      await tick();

      sinon.assert.calledOnce(s.transcripts.persistBatch);
    } finally {
      await s.session.close(true, 'test_cleanup');
    }
  });

  it('WS spoken input keeps eligibility local to each fresh provider epoch', async () => {
    const old = await fixture(true, 'websocket');
    const fresh = await fixture(true, 'websocket', 2);

    try {
      submitSample(old, 1);
      fresh.emit(userCaption());
      await tick();

      sinon.assert.notCalled(fresh.transcripts.persistBatch);

      old.emit(userCaption());
      await tick();

      sinon.assert.calledOnce(old.transcripts.persistBatch);
    } finally {
      await old.session.close(true, 'test_cleanup');
      await fresh.session.close(true, 'test_cleanup');
    }
  });

  for (const transport of ['webrtc', undefined] as const) {
    it(`WS spoken input leaves ${transport ?? 'unobserved'} transport captions unchanged`, async () => {
      const s = await fixture(true, transport);

      try {
        s.emit(userCaption());
        await tick();

        sinon.assert.calledOnce(s.transcripts.persistBatch);
        sinon.assert.notCalled(s.logger.warn);
      } finally {
        await s.session.close(true, 'test_cleanup');
      }
    });
  }

  it('WS spoken input leaves saved typed input, assistant captions and provider acknowledgements intact', async () => {
    const s = await fixture(true, 'websocket');
    const input = {
      id: 'typed-message',
      conversationId: 'conversation',
      role: 'user' as const,
      content: [{ type: 'text' as const, text: 'typed approval' }]
    };

    s.inputs.persist.resolves(input);
    s.delegations.typedInput.resolves();

    try {
      await s.session.command({
        version: 1,
        id: 'typed-command',
        sessionId: 'session',
        epoch: 1,
        generation: 1,
        type: 'voice.input.text',
        payload: { text: 'typed approval' }
      });
      s.emit({
        ...userCaption('assistant'),
        speaker: 'assistant'
      });
      s.emit({
        type: 'ack',
        commandId: 'typed-command',
        commandType: 'session.commentary.append'
      });
      s.emit(userCaption('unbacked-spoken'));
      await tick();

      sinon.assert.calledOnce(s.inputs.persist);
      sinon.assert.calledOnce(s.delegations.typedInput);
      sinon.assert.calledOnce(s.transcripts.persistBatch);
      assert.equal(s.transcripts.persistBatch.firstCall.args[2][0].fragment.speaker, 'assistant');

      assert(s.events.some(event => event.type === 'voice.provider.accepted' && event.commandId === 'typed-command'));

      assert.equal(s.session.identity.contextRevision, 1);
    } finally {
      await s.session.close(true, 'test_cleanup');
    }
  });

  it('acknowledges saved typed input without waiting for a provider receipt', async () => {
    const s = await fixture();
    const input = {
      id: 'typed-message',
      conversationId: 'conversation',
      role: 'user' as const,
      content: [{ type: 'text' as const, text: 'Please reply with blue umbrella' }]
    };

    s.inputs.persist.resolves(input);

    let release!: () => void;

    s.delegations.typedInput.returns(new Promise<void>(resolve => {
      release = resolve;
    }));

    const command = {
      version: 1 as const,
      id: 'typed-command',
      sessionId: 'session',
      epoch: 1,
      generation: 1,
      type: 'voice.input.text' as const,
      payload: { text: 'Please reply with blue umbrella' }
    };

    try {
      const pending = s.session.command(command);

      await tick();
      assert(!s.events.some(event => event.type === 'voice.command.accepted'
        && event.commandId === command.id));
      release();
      await pending;

      assert.equal(s.events.filter(event => event.type === 'voice.command.accepted'
        && event.commandId === command.id).length, 1);
      sinon.assert.calledOnce(s.inputs.persist);
      sinon.assert.calledOnce(s.delegations.typedInput);

      assert(!s.events.some(event => event.type === 'voice.provider.accepted'));
    } finally {
      release?.();
      await s.session.close(true, 'test_cleanup');
    }
  });

  it('reports only the user revision committed by each transcript batch, after persistence', async () => {
    const clock = sandbox.useFakeTimers({ toFake: ['performance', 'Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const s = await fixture();
    let release!: () => void;
    s.transcripts.persistBatch.onFirstCall().returns(new Promise<void>(resolve => { release = resolve; }));

    try {
      s.emit({ type: 'transcript', id: 'approval', speaker: 'user', text: 'I', startMs: 0, endMs: 100 });
      await tick();
      await clock.tickAsync(300);
      s.emit({ type: 'transcript', id: 'approval-suffix', speaker: 'user', text: ' approve', startMs: 100, endMs: 200 });
      s.emit({ type: 'transcript', id: 'ack', speaker: 'assistant', text: 'Okay', startMs: 200, endMs: 300 });
      await tick();
      sinon.assert.notCalled(s.delegations.contextChanged);
      release();
      await tick();
      await tick();

      const proofs = s.delegations.contextChanged.args.map(args => args[1]);
      assert.deepEqual(proofs, [
        { revision: 1, receivedAtMonotonic: 0 },
        { revision: 2, receivedAtMonotonic: 300 }
      ]);
      assert.equal(s.session.contextRevision, 2);
    } finally {
      release();
      await s.session.close(false, 'end_call');
    }
  });

  it('measures only application queue waiting for the matching handoff', async () => {
    const clock = sandbox.useFakeTimers({ toFake: ['performance', 'Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const s = await fixture();
    s.logger.isDebugEnabled.returns(true);
    let release!: () => void;
    s.transcripts.persistBatch.returns(new Promise<void>(resolve => {
      release = resolve;
    }));

    try {
      s.emit({
        type: 'transcript',
        id: 'caption',
        speaker: 'user',
        text: 'Synthetic lookup',
        startMs: 0,
        endMs: 100
      });

      await tick();

      s.emit({ type: 'delegation', id: 'handoff', offsetMs: 100 });

      await clock.tickAsync(75);

      sinon.assert.notCalled(s.delegations.created);

      release();

      await tick();

      flushLatencyDiagnostics();

      sinon.assert.calledOnceWithExactly(s.delegations.created, s.session, 'handoff', 100);

      const fields = s.logger.debug.args.filter(([message]) => message === 'Latency observation')
        .map(([, value]) => value as Record<string, unknown>).find(value => value.stage === 'voice.handoff.queue');

      assert.equal(fields?.queueMs, 75);
      assert.equal(fields?.delegationId, 'handoff');
      assert.equal(fields?.sessionId, 'session');
    } finally {
      release();

      await s.session.close(false, 'end_call');

      flushLatencyDiagnostics();
    }
  });

  it('delivers startup audio only after persisted client readiness without dropping frames', async () => {
    const s = await fixture(false);
    let release!: () => void;
    s.sessions.update.onFirstCall().returns(new Promise<boolean>(resolve => {
      release = () => resolve(true);
    }));

    try {
      s.emit({
        type: 'ready',
        model: 'gpt-live-1.1',
        voice: 'marin',
        sampleRate: 24_000,
        providerSessionId: 'provider'
      });

      await tick();

      s.emit({ type: 'audio', pcm: new Uint8Array([1, 2, 3, 4]) });
      s.emit({ type: 'audio', pcm: new Uint8Array([5, 6]) });

      assert.equal(s.events.filter(event => event.type === 'voice.audio.delta').length, 0);

      release();

      await tick();

      const delivery = s.events.filter(event => ['voice.session.ready', 'voice.audio.delta'].includes(event.type));

      assert.deepEqual(delivery.map(event => event.type), ['voice.session.ready', 'voice.audio.delta', 'voice.audio.delta']);
      assert.deepEqual(delivery.slice(1).map(event => event.payload.audio), ['AQIDBA==', 'BQY=']);
    } finally {
      release?.();

      await s.session.close(false, 'end_call');
    }
  });

  it('bounds startup output and keeps End Call authoritative before readiness', async () => {
    const s = await fixture(false);
    s.emit({ type: 'audio', pcm: new Uint8Array(24_000) });
    s.emit({ type: 'audio', pcm: new Uint8Array(2) });

    await tick();
    await tick();

    assert(s.events.some(event => event.type === 'voice.error' && event.payload.code === 'voice_startup_audio_overload'));

    assert.equal(s.events.filter(event => event.type === 'voice.audio.delta').length, 0);

    await s.session.close(false, 'end_call');

    sinon.assert.calledOnce(s.ended);
  });

  it('never publishes queued startup audio after End Call races the readiness write', async () => {
    const s = await fixture(false);
    let release!: () => void;
    s.sessions.update.onFirstCall().returns(new Promise<boolean>(resolve => {
      release = () => resolve(true);
    }));
    s.emit({
      type: 'ready',
      model: 'gpt-live-1.1',
      voice: 'marin',
      sampleRate: 24_000,
      providerSessionId: 'provider'
    });

    await tick();

    s.emit({ type: 'audio', pcm: new Uint8Array([1, 2]) });
    const closing = s.session.close(false, 'end_call');
    release();

    await closing;

    assert.equal(s.events.filter(event => ['voice.session.ready', 'voice.audio.delta'].includes(event.type)).length, 0);
    sinon.assert.calledOnce(s.recorder.append);
  });

  it('archives startup audio before final provider output when End Call interrupts readiness', async () => {
    const s = await fixture(false);
    s.emit({ type: 'audio', pcm: new Uint8Array([1, 2]) });
    s.upstream.close.callsFake(async () => {
      s.emit({ type: 'audio', pcm: new Uint8Array([3, 4]) });
    });

    await s.session.close(false, 'end_call');

    assert.deepEqual(s.recorder.append.getCalls().map(call => [...call.args[1]]), [[1, 2], [3, 4]]);
    assert.equal(s.events.filter(event => event.type === 'voice.audio.delta').length, 0);
  });

  it('keeps verified result speech separate from earlier progress without changing user grouping', async () => {
    const s = await fixture();
    s.emit({
      type: 'transcript',
      id: 'progress',
      speaker: 'assistant',
      text: 'I am checking. ',
      startMs: 0,
      endMs: 100
    });
    s.emit({
      type: 'transcript',
      id: 'user-prefix',
      speaker: 'user',
      text: 'Keep ',
      startMs: 0,
      endMs: 100
    });
    s.session.context('commentary', 'Verified result: green', 'delegation', 'result:task:1', 'task_result');
    s.emit({
      type: 'transcript',
      id: 'result',
      speaker: 'assistant',
      text: 'It is green.',
      startMs: 110,
      endMs: 200
    });
    s.emit({
      type: 'transcript',
      id: 'user-suffix',
      speaker: 'user',
      text: 'listening.',
      startMs: 110,
      endMs: 200
    });
    const rows = s.session.entries();

    assert.deepEqual(rows.filter(row => row.speaker === 'assistant').map(row => row.text), ['I am checking. ', 'It is green.']);
    assert.equal(rows.filter(row => row.speaker === 'user').length, 1);
    assert.equal(rows.find(row => row.speaker === 'user')?.text, 'Keep listening.');

    await s.session.close(false, 'end_call');
  });

  it('still closes the call for a real receipt persistence failure', async () => {
    const s = await fixture();
    s.delegations.acknowledged.rejects(new Error('Database unavailable'));
    s.emit({ type: 'ack', commandId: 'approval-readback', commandType: 'context' });

    await tick();
    await tick();

    assert(s.events.some(event => event.type === 'voice.session.state'
      && event.payload.reason === 'voice_persistence_failed'));

    await s.session.close(false, 'end_call');
  });

  it('batches consecutive captions losslessly without crossing a delegation event', async () => {
    const s = await fixture();
    const order: string[] = [];
    s.transcripts.persistBatch.callsFake(async (_identity, _connection, updates) => {
      order.push(updates.map(item => item.fragment.id).join(','));
    });
    s.delegations.created.callsFake(async () => {
      order.push('delegation');
    });

    for (let n = 0; n < 3; n++)
      s.emit({
        type: 'transcript',
        id: String(n),
        speaker: 'assistant',
        text: 'Mm. ',
        startMs: n * 200,
        endMs: (n + 1) * 200
      });

    s.emit({ type: 'delegation', id: 'task', offsetMs: 600 });

    for (let n = 3; n < 5; n++)
      s.emit({
        type: 'transcript',
        id: String(n),
        speaker: 'user',
        text: 'Yes. ',
        startMs: n * 200,
        endMs: (n + 1) * 200
      });

    await s.session.close(false, 'end_call');

    assert.deepEqual(order, ['0,1,2', 'delegation', '3,4']);
    assert.equal(
      s.events.filter(event => event.type.startsWith('conversation.entry.')).length,
      5,
      'Every fragment remains visible immediately'
    );
  });

  it('sends the saved conversation sequence after the optimistic caption', async () => {
    const s = await fixture();
    s.transcripts.persistBatch.callsFake(async (_identity, _connection, updates, created) => {
      created?.(updates[0].entry.messageId, 10);
    });

    s.emit({ type: 'transcript', id: 'readback', speaker: 'assistant', text: '391.', startMs: 0, endMs: 200 });
    const caption = s.events.find(event => event.type === 'conversation.entry.added');
    assert(caption);
    assert(!s.events.some(event => event.type === 'message.persisted'));
    await tick();

    const persisted = s.events.find(event => event.type === 'message.persisted');
    assert(persisted);
    assert.deepEqual(persisted.payload, {
      provenance: 'spoken', messageId: (caption.payload.entry as { messageId: string }).messageId, sequence: 10
    });
    assert(persisted.sequence > caption.sequence);
    await s.session.close(false, 'end_call');
  });

  it('bounds burst batches while preserving every transcript fragment on close', async () => {
    const s = await fixture();

    for (let n = 0; n < 70; n++)
      s.emit({
        type: 'transcript',
        id: String(n),
        speaker: 'assistant',
        text: 'Okay. ',
        startMs: n * 200,
        endMs: (n + 1) * 200
      });

    await s.session.close(false, 'end_call');

    const batches = s.transcripts.persistBatch.getCalls().map(call => call.args[2]);

    assert.deepEqual(batches.map(batch => batch.length), [32, 32, 6]);
    assert.deepEqual(
      batches.flatMap(batch => batch.map(item => item.fragment.id)),
      Array.from({ length: 70 }, (_, n) => String(n))
    );
  });

  it('releases audio ownership and reports closed while recording upload is still pending', async () => {
    const s = await fixture();
    let finish!: () => void;
    s.recorder.close.callsFake(() => new Promise<void>(resolve => {
      finish = resolve;
    }));
    s.recordingChanged({ status: 'active', fullCallActive: true });

    await s.session.close(false, 'end_call');

    assert.equal(s.session.identity.status, 'closed');
    assert.equal(s.session.identity.recordingStatus, 'finalizing');

    assert(s.events.some(event => event.type === 'voice.session.closed' && event.payload.tasksPreserved));

    sinon.assert.calledOnce(s.ended);
    sinon.assert.calledOnce(s.delegations.detach);

    let finalStateSaved!: () => void;
    s.sessions.update.returns(new Promise<boolean>(resolve => {
      finalStateSaved = () => resolve(true);
    }));
    let finalized = false;
    const pending = s.session.recordingsFinalized().then(() => {
      finalized = true;
    });
    finish();

    await tick();

    assert.equal(finalized, false, 'Process finalization includes the final session-state write');

    finalStateSaved();

    await pending;
    await s.session.close(false, 'end_call');

    sinon.assert.calledOnce(s.recorder.close);
    sinon.assert.calledOnce(s.upstream.close);
  });

  it('accepts final playback telemetry while closing without accepting new media commands', async () => {
    const s = await fixture();
    let finish!: () => void;
    s.upstream.close.callsFake(() => new Promise<void>(resolve => {
      finish = resolve;
    }));
    s.emit({ type: 'audio', pcm: new Uint8Array(480) });
    const closed = s.session.close(true, 'provider_failure');

    await tick();

    const report = {
      version: 1 as const,
      id: 'final-playback',
      sessionId: 'session',
      epoch: 1,
      generation: 1,
      type: 'voice.playback.report' as const,
      payload: {
        receivedSequence: 0,
        playedSamples: 240,
        queuedSamples: 0,
        discardedSamples: 0
      }
    };

    try {
      await s.session.command(report);

      assert.equal(s.session.identity.playback?.playedSamples, 240);
      await assert.rejects(s.session.command({ ...report, id: 'old-report', generation: 0 }), /Obsolete/);
      await assert.rejects(
        s.session.command({
          ...report,
          id: 'new-mute',
          type: 'voice.microphone.mute',
          payload: { muted: false }
        }),
        /not ready/
      );
      sinon.assert.notCalled(s.upstream.setMicrophoneMuted);
    } finally {
      finish();

      await closed;
    }
  });

  it('does not mistake recording consent for successful worker capture after storage fails', async () => {
    const s = await fixture();
    s.session.identity.fullCallRecordingEnabled = true;
    s.emit({
      type: 'recording',
      update: { status: 'partial', fullCallActive: false, reason: 'recording_storage_failed' }
    });

    assert.equal(s.session.identity.recordingStatus, 'partial');

    const state = s.events.filter(event => event.type === 'voice.recording.updated').at(-1);

    assert.equal(state?.payload.fullCallActive, false);
    assert.equal(state?.payload.status, 'partial');
    assert.equal(s.session.identity.fullCallRecordingEnabled, true, 'Consent is independent of actual capture state');

    await s.session.close(false, 'end_call');
  });

  it('does not charge provider keepalive silence against delayed microphone pacing', async () => {
    const s = await fixture();
    let now = performance.now();
    sandbox.stub(performance, 'now').callsFake(() => now);
    const runTick = Reflect.get(s.session, 'tick').bind(s.session) as (idleMs: number) => void;
    let sequence = 0;
    let sampleOffset = 0;

    // Model an authenticated 160 ms network batch repeatedly. Synthetic silence
    // bridges the gap, then four valid 40 ms capture frames arrive in wire order.
    for (let batch = 0; batch < 12; batch++) {
      now += 160;
      runTick(30_000);

      for (let frame = 0; frame < 4; frame++) {
        s.session.audio({
          sequence: sequence++,
          sampleOffset,
          capturedAtMs: now,
          pcm: new Uint8Array(1920)
        });
        sampleOffset += 960;
      }
    }

    assert.equal(s.recorder.append.callCount, 48);
    assert.equal(s.upstream.appendAudio.callCount, 60);
    // The fix must still reject actual unpaced microphone input.
    assert.throws(() => {
      for (let frame = 0; frame < 8; frame++) {
        s.session.audio({
          sequence: sequence++,
          sampleOffset,
          capturedAtMs: now,
          pcm: new Uint8Array(1920)
        });
        sampleOffset += 960;
      }
    }, /real-time pacing/);

    await s.session.close(false, 'end_call');
  });

  it('exposes only the existing close completion after provider and durable retirement', async () => {
    const f = await fixture();

    assert.equal(f.session.closingCompletion, undefined);

    let releaseProvider!: () => void;
    let releaseDurable!: () => void;

    f.transcripts.persistBatch.returns(new Promise<void>(resolve => {
      releaseDurable = resolve;
    }));
    f.upstream.close.callsFake(async () => {
      f.emit({
        type: 'transcript',
        id: 'final-on-close',
        speaker: 'assistant',
        text: 'Final',
        startMs: 0,
        endMs: 100
      });
      await new Promise<void>(resolve => {
        releaseProvider = resolve;
      });
    });

    const closing = f.session.close(true, 'connection_lost');

    assert.equal(f.session.closingCompletion, closing);

    let finished = false;

    void closing.then(() => {
      finished = true;
    });
    await tick();

    assert.equal(finished, false);

    assert(f.session.identity.leaseExpiresAt > 0);
    releaseProvider();
    await tick();

    assert.equal(finished, false, 'Durable persistence remains part of owner retirement');

    assert(f.session.identity.leaseExpiresAt > 0);
    releaseDurable();
    await closing;

    assert.equal(f.session.identity.status, 'disconnected');
    assert.equal(f.session.identity.leaseExpiresAt, 0);
    sinon.assert.calledOnce(f.upstream.close);
    sinon.assert.calledOnce(f.ended);
    assert.equal(f.session.closingCompletion, closing);
  });

  it('keeps final transcript persistence and recording cleanup when provider close fails', async () => {
    const s = await fixture();
    s.upstream.close.callsFake(async () => {
      s.emit({
        type: 'transcript',
        id: 'last',
        speaker: 'assistant',
        text: 'Last partial',
        startMs: 0,
        endMs: 100
      });

      throw new Error('Provider connection lost');
    });

    await s.session.close(true, 'network_lost');
    await tick();

    sinon.assert.calledOnce(s.transcripts.persistBatch);
    sinon.assert.calledOnce(s.recorder.close);
    sinon.assert.calledOnce(s.ended);

    assert(s.events.some(event => event.type === 'voice.session.closed' && event.payload.state === 'disconnected'
      && event.payload.finalizationComplete === false && event.payload.usageComplete === false));
  });

  it('does not relabel active full-call recording as available when a segment finishes', async () => {
    const s = await fixture();
    s.recordingChanged({ status: 'available', fullCallActive: true });

    assert.equal(s.session.identity.recordingStatus, 'active');
    assert.equal(s.events.at(-1)?.payload.status, 'active');

    await s.session.close(false, 'end_call');
    await tick();
  });

  it('marks failed recording finalization partial without hiding call closure', async () => {
    const s = await fixture();
    s.recorder.close.rejects(new Error('Storage unavailable'));

    await s.session.close(false, 'end_call');
    await tick();

    assert.equal(s.session.identity.recordingStatus, 'partial');

    assert(s.events.some(event => event.type === 'voice.session.closed'));

    sinon.assert.calledOnce(s.ended);
  });

  it('releases a failed provider connection for bounded replacement instead of terminating the client call', async () => {
    const s = await fixture();
    s.emit({
      type: 'error',
      code: 'live_transport_error',
      message: 'Provider connection lost',
      fatal: true,
      recoverable: true
    });

    await s.session.close(true, 'provider_lost');
    await tick();

    assert(s.events.some(event => event.type === 'voice.error' && event.payload.fatal === false
      && event.payload.recoveryAvailable === true));
    assert(s.events.some(event => event.type === 'voice.session.closed' && event.payload.state === 'disconnected'
      && event.payload.tasksPreserved));

    sinon.assert.calledOnce(s.upstream.close);
  });

  it('drops in-flight capture when the provider reports a recoverable send failure', async () => {
    const s = await fixture();
    s.upstream.appendAudio.callsFake(() => {
      s.emit({
        type: 'error',
        code: 'live_audio_overload',
        message: 'Provider queue full',
        fatal: true,
        recoverable: true
      });

      throw new Error('Provider queue full');
    });
    const frame = {
      sequence: 0,
      sampleOffset: 0,
      capturedAtMs: 0,
      pcm: Uint8Array.of(1, 0)
    };
    s.session.audio(frame);
    s.session.audio({ ...frame, sequence: 1, sampleOffset: 1 });

    await s.session.close(true, 'provider_overload');
    await tick();

    sinon.assert.calledOnce(s.upstream.appendAudio);
    sinon.assert.notCalled(s.recorder.append);
    assert.equal(s.events.filter(event => event.type === 'voice.error').length, 1);

    assert(s.events.filter(event => event.type === 'voice.error').every(event => event.payload.fatal === false));
  });

  it('reports terminal provider quota failure without recovery while preserving accepted tasks', async () => {
    const s = await fixture();
    s.emit({
      type: 'error',
      code: 'live_provider_quota_exhausted',
      message: 'OpenAI API credits are exhausted.',
      fatal: true,
      recoverable: false,
      diagnostic: { stage: 'create', httpStatus: 429 }
    });

    await s.session.close(true, 'live_provider_quota_exhausted');
    await tick();

    const error = s.events.find(event => event.type === 'voice.error');

    assert.equal(error?.payload.code, 'live_provider_quota_exhausted');
    assert.equal(error?.payload.fatal, true);
    assert.equal(error?.payload.recoveryAvailable, false);
    assert.equal(error?.payload.diagnostic, undefined);

    assert(s.events.some(event => event.type === 'voice.session.closed'
      && event.payload.state === 'disconnected' && event.payload.tasksPreserved));

    sinon.assert.calledOnce(s.upstream.close);
  });
});
