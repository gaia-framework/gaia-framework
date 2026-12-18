import assert from 'node:assert/strict';
import sinon from 'sinon';
import OpenAI from 'openai';
import { OpenAILiveRtcConnection } from './OpenAILiveRtcConnection.js';
import { OpenAILiveSideband } from './OpenAILiveSideband.js';
import type { VoiceMediaPeer, VoiceMediaPeerEvents, VoiceMediaPeerState } from '../../../../../../domain/ports/speech/VoiceMediaPeer.js';
import type { VoiceConnectionObserver } from '../../../../../../application/services/voice/session/VoiceConnectionDiagnostics.js';
import type { VoiceProviderEvent, VoiceResponsesBackend } from '../../../../../../domain/ports/speech/VoiceProvider.js';

describe('OpenAI RTC startup and command ownership', () => {
  const sandbox = sinon.createSandbox();

  afterEach(() => sandbox.restore());

  const session = {
    id: 'provider-test',
    model: 'gpt-live-1.1',
    store: false,
    delegation: { type: 'client' },
    audio: { output: { voice: 'marin' } }
  };
  const response = { session, transport: { type: 'webrtc' as const, sdp: 'answer' } };

  function fixture(standbyTimeoutSeconds?: number, receiptReadback?: 'active_call', observe?: VoiceConnectionObserver) {
    const client = new OpenAI({ apiKey: 'test-fixture', maxRetries: 0 });
    const create = sandbox.stub(client.live, 'create').resolves(response);
    const hangup = sandbox.stub(client.live.sessions, 'hangup').resolves();
    const attach = sandbox.stub(OpenAILiveSideband.prototype, 'connect').resolves();
    const observerSend = sandbox.stub(OpenAILiveSideband.prototype, 'send').returns(false);
    const observerClose = sandbox.stub(OpenAILiveSideband.prototype, 'close');
    const events: VoiceProviderEvent[] = [];
    let engine!: VoiceMediaPeerEvents;
    const peer: VoiceMediaPeer = {
      createOffer: sandbox.stub().resolves('offer'),
      acceptAnswer: sandbox.stub().resolves(),
      controlReady: false,
      sendControl: sandbox.stub(),
      appendAudio: sandbox.stub(),
      setMicrophoneMuted: sandbox.stub(),
      close: sandbox.stub()
    };
    const abort = new AbortController();

    let videoRequested = false;
    const start = (responsesBackend?: VoiceResponsesBackend, azureDeployment?: string, model = session.model, video = false) =>
      OpenAILiveRtcConnection.connect(client, {
        responsesBackend,
        model,
        voice: 'marin',
        instructions: 'GAIA',
        history: [],
        signal: abort.signal
      }, (sink, requestVideo) => {
        videoRequested = !!requestVideo;
        engine = sink;

        return peer;
      }, event => events.push(event), { standbyTimeoutSeconds, receiptReadback, observe, azureDeployment, video });

    return {
      create,
      hangup,
      attach,
      observerSend,
      observerClose,
      events,
      peer,
      abort,
      start,
      videoRequested: () => videoRequested,
      control: (event: unknown) => engine.control(event),
      audio: (pcm: Uint8Array) => engine.audio(pcm),
      state: (state: VoiceMediaPeerState) => engine.state(state),
      discard: (samples: number, reason?: string) => engine.dropped(samples, reason)
    };
  }

  const settled = () => new Promise<void>(resolve => setImmediate(resolve));

  for (const [model, video, deployment, expected] of [
    ['gpt-live-1.2', true, undefined, true],
    ['gpt-live-1.2', false, undefined, false],
    ['gpt-live-1.1', true, undefined, false],
    ['gpt-live-1.2', true, 'azure-deployment', false],
  ] as const) {
    it(`negotiates video only on managed 1.2 (${model}, enabled=${video}, ${deployment ?? 'OpenAI'})`, async () => {
      const f = fixture();
      const send = f.peer.appendVideo = sandbox.stub();
      const connection = f.start(undefined, deployment, model, video);
      await settled();

      assert.equal(f.videoRequested(), expected);
      sinon.assert.notCalled(send);
      assert.equal(f.create.firstCall.args[0].session.model, deployment ?? model);
      f.control({ type: 'session.closed', usage: { seconds: 1 } });
      await connection.close();
    });
  }

  it('rejects an already cancelled call before starting negotiation', () => {
    const f = fixture();
    f.abort.abort();
    assert.throws(() => f.start(), { name: 'AbortError' });
    sinon.assert.notCalled(f.peer.createOffer as sinon.SinonStub);
    sinon.assert.notCalled(f.create);
  });

  it('returns a closable connection while the initial offer is pending', async () => {
    const f = fixture();
    let resolveOffer!: (sdp: string) => void;
    const offer = new Promise<string>(resolve => { resolveOffer = resolve; });
    const createOffer = f.peer.createOffer as sinon.SinonStub;
    createOffer.returns(offer);
    const connection = f.start();
    sinon.assert.calledOnce(createOffer);
    await connection.close();
    resolveOffer('late offer');
    await settled();
    sinon.assert.notCalled(f.create);
    sinon.assert.calledOnce(f.peer.close as sinon.SinonStub);
    assert.equal(f.events.some(event => event.type === 'error'), false);
  });

  it('does not read any WebRTC stats without an observer', async () => {
    const f = fixture();
    const read = f.peer.readNetworkStats = sandbox.stub().resolves({});
    const connection = f.start();
    await settled();
    f.state('connected');
    f.state('disconnected');
    f.state('connected');
    await settled();
    f.control({ type: 'session.closed', usage: { seconds: 1 } });
    await connection.close();
    sinon.assert.notCalled(read);
  });

  it('observes a temporary disconnect and recovery without touching audio or expiring the grace timer early', async () => {
    const clock = sandbox.useFakeTimers();
    const observe = sandbox.stub();
    const f = fixture(undefined, undefined, observe);
    const read = f.peer.readNetworkStats = sandbox.stub().resolves({
      packetsLost: 2, packetsReceived: 36, roundTripTimeMs: 41, jitterMs: 3.4,
      remotePacketsLost: 1, remoteJitterMs: 6, address: 'private-network', id: 'secret'
    });
    const connection = f.start();
    await clock.tickAsync(1);
    f.state('connected');
    f.control({ type: 'session.started', session });
    await clock.tickAsync(15_001);
    f.state('disconnected');
    f.state('disconnected');
    await clock.tickAsync(7999);
    f.state('connected');
    await clock.tickAsync(5);

    assert.deepEqual(f.events.map(event => event.type), ['ready']);
    assert.equal(read.callCount, 4);
    const samples = observe.args.filter(([name]) => name === 'voice.provider.rtc.sample');
    assert.equal(samples.length, 4);
    assert.equal(samples[1][1].timerLagMs, 0);
    assert.equal(samples[2][1].status, 'disconnected');
    assert.equal(samples[2][1].packetsLost, 2);
    assert.equal(samples[2][1].roundTripTimeMs, 41);
    assert.equal(samples[2][1].remoteJitterMs, 6);
    assert.doesNotMatch(JSON.stringify(observe.args), /private-network|secret/);
    sinon.assert.calledWith(observe, 'voice.provider.rtc.state', sinon.match({ status: 'connected', recovered: true, elapsedMs: 7999 }));
    f.control({ type: 'session.closed', usage: { seconds: 23 } });
    await connection.close();
    await clock.tickAsync(45_000);
    assert.equal(read.callCount, 4);
    assert.equal(clock.countTimers(), 0);
  });

  it('stops diagnostic sampling on excessive flapping without stopping the connection', async () => {
    const clock = sandbox.useFakeTimers();
    const observe = sandbox.stub();
    const f = fixture(undefined, undefined, observe);
    const read = f.peer.readNetworkStats = sandbox.stub().resolves({});
    const connection = f.start();
    await clock.tickAsync(1);
    f.control({ type: 'session.started', session });
    for (let i = 0; i < 65; i++)
      f.state(i % 2 ? 'disconnected' : 'connected');
    await clock.tickAsync(30_000);
    sinon.assert.notCalled(read);
    assert.equal(observe.callCount, 64);
    assert.deepEqual(f.events.map(event => event.type), ['ready']);
    assert.equal(clock.countTimers(), 0);
    await connection.close();
  });

  it('keeps the eight second disconnect deadline even with a stalled native stats request', async () => {
    const clock = sandbox.useFakeTimers();
    const observe = sandbox.stub();
    const f = fixture(undefined, undefined, observe);
    let complete!: (value: { packetsLost: number }) => void;
    const stats = new Promise<{ packetsLost: number }>(resolve => { complete = resolve; });
    const read = f.peer.readNetworkStats = sandbox.stub().returns(stats);
    const connection = f.start();
    await clock.tickAsync(1);
    f.state('connected');
    f.control({ type: 'session.started', session });
    await clock.tickAsync(30_100);
    f.state('disconnected');
    await clock.tickAsync(7999);
    assert(!f.events.some(event => event.type === 'error'));
    await clock.tickAsync(1);
    assert.deepEqual(f.events.filter(event => event.type === 'error').map(event => event.code), ['live_media_disconnected']);
    await connection.close();
    complete({ packetsLost: 123 });
    await clock.tickAsync(30_000);
    sinon.assert.calledOnce(read);
    sinon.assert.calledOnce(f.hangup);
    assert(!observe.args.some(([name]) => name === 'voice.provider.rtc.sample'));
    assert.equal(clock.countTimers(), 0);
  });

  it('isolates rejected and unavailable stats and ignores late state changes after local close', async () => {
    const clock = sandbox.useFakeTimers();
    const observe = sandbox.stub();
    const f = fixture(undefined, undefined, observe);
    const read = f.peer.readNetworkStats = sandbox.stub();
    read.onFirstCall().rejects(new Error('private failure'));
    read.onSecondCall().throws(new Error('private failure'));
    read.onThirdCall().resolves({ jitterMs: -1, roundTripTimeMs: Infinity, packetsReceived: 4 });
    const connection = f.start();
    await clock.tickAsync(1);
    f.state('connected');
    f.control({ type: 'session.started', session });
    await clock.tickAsync(30_001);
    await connection.close();
    f.state('failed');
    assert.deepEqual(f.events.map(event => event.type), ['ready']);
    assert.equal(observe.args.filter(([, data]) => data.available === false).length, 2);
    sinon.assert.calledWith(observe, 'voice.provider.rtc.sample', sinon.match({ packetsReceived: 4, jitterMs: undefined, roundTripTimeMs: undefined }));
    assert.doesNotMatch(JSON.stringify(observe.args), /private failure/);
    assert.equal(clock.countTimers(), 0);
  });

  for (const stage of ['offer', 'create', 'sideband', 'answer', 'provider_ready'] as const)
    it('identifies a startup timeout waiting for ' + stage, async () => {
      const clock = sandbox.useFakeTimers();
      const f = fixture();

      if (stage === 'offer')
        (f.peer.createOffer as sinon.SinonStub).returns(new Promise(() => {}));
      if (stage === 'create')
        f.create.returns(new Promise(() => {}) as ReturnType<typeof f.create>);
      if (stage === 'sideband')
        f.attach.returns(new Promise(() => {}));
      if (stage === 'answer')
        (f.peer.acceptAnswer as sinon.SinonStub).returns(new Promise(() => {}));

      const connection = f.start();

      await clock.tickAsync(30001);

      const error = f.events.find(event => event.type === 'error');
      assert(error?.type === 'error');

      assert.equal(error.code, 'live_startup_timeout');
      assert.equal(error.diagnostic?.stage, stage);

      assert(!f.events.some(event => event.type === 'ready'));

      await clock.tickAsync(3001);
      await connection.close();
    });

  it('creates a non-storing delegated RTC session and attaches its observer before applying the answer', async () => {
    const f = fixture();
    const connection = f.start();

    try {
      await settled();

      sinon.assert.calledOnceWithExactly(f.create, {
        session: {
          model: 'gpt-live-1.1',
          store: false,
          delegation: { type: 'client' },
          instructions: 'GAIA',
          audio: { output: { voice: 'marin' } },
          input: []
        },
        transport: { type: 'webrtc', sdp: 'offer' }
      },
        sinon.match({ maxRetries: 0, timeout: 15000, signal: sinon.match.instanceOf(AbortSignal) }));
      sinon.assert.callOrder(f.attach, f.peer.acceptAnswer as sinon.SinonStub);
      assert.equal(typeof (f.attach.firstCall.thisValue as OpenAILiveSideband)['archive'], 'function');

      assert(!f.events.some(event => event.type === 'ready'));
      f.control({ type: 'session.started', session });

      assert.equal(f.events.filter(event => event.type === 'ready').length, 1);

      f.control({ type: 'session.started', session });

      assert.equal(f.events.filter(event => event.type === 'ready').length, 1);
    } finally {
      await connection.close();
    }

    sinon.assert.calledOnce(f.hangup);
    sinon.assert.calledOnce(f.peer.close as sinon.SinonStub);
  });

  it('uses Azure WebRTC for speech and its control-only sideband for command acknowledgments', async () => {
    const f = fixture(undefined, 'active_call');
    const deployment = 'azure-voice';
    const connection = f.start(undefined, deployment);

    try {
      await settled();
      const sideband = f.attach.firstCall.thisValue as OpenAILiveSideband;
      assert.equal(sideband['archive'], undefined);
      f.control({ type: 'session.started', session: { ...session, model: deployment } });

      const pcm = new Uint8Array([255, 127]);
      f.audio(pcm);
      assert.deepEqual(f.events.at(-1), { type: 'audio', pcm });

      f.observerSend.returns(true);
      connection.appendContext('commentary', 'Result ready', null, 'result');
      const ack = { type: 'session.commentary.appended', client_event_id: 'result' };
      sideband['acknowledge'](ack);
      f.control(ack);

      sinon.assert.calledOnce(f.observerSend);
      sinon.assert.notCalled(f.peer.sendControl as sinon.SinonStub);
      assert.deepEqual(f.events.map(event => event.type), ['ready', 'audio', 'ack']);
    } finally {
      f.control({ type: 'session.closed', usage: { seconds: 1 } });
      await connection.close();
    }
  });

  it('keeps the same WebRTC call and microphone ready across standby and wake', async () => {
    const f = fixture(5);
    const connection = f.start();

    try {
      await settled();
      sinon.assert.calledOnceWithMatch(f.create, {
        session: { wake_policy: { type: 'speech' }, idle_timeout_s: 5 }
      });
      f.control({ type: 'session.started', session });
      f.control({ type: 'session.resumed', event_id: 'first-wake' });
      f.control({ type: 'session.paused', event_id: 'idle' });

      const audio = new Uint8Array(960);
      connection.appendAudio(audio);
      connection.appendContext('commentary', 'Your result is ready.', null, 'saved-result');
      f.control({ type: 'session.resumed', event_id: 'second-wake', client_event_id: 'saved-result' });
      assert.deepEqual(f.events.map(event => event.type), ['ready']);

      f.control({ type: 'session.commentary.appended', client_event_id: 'saved-result' });
      f.control({ type: 'session.usage.updated', usage: { seconds: 17, active_seconds: 12, paused_seconds: 5 } });

      assert.deepEqual(f.events.map(event => event.type), ['ready', 'ack', 'usage']);
      assert.deepEqual(f.events.at(-1), { type: 'usage', seconds: 17, final: false });
      sinon.assert.calledOnceWithExactly(f.peer.setMicrophoneMuted as sinon.SinonStub, false);
      sinon.assert.calledOnceWithExactly(f.peer.appendAudio as sinon.SinonStub, audio);
      sinon.assert.notCalled(f.hangup);
    } finally {
      f.control({ type: 'session.closed', usage: { seconds: 17, active_seconds: 12, paused_seconds: 5 } });
      await connection.close();
    }
  });

  for (const mode of ['client', 'responses'] as const) {
    it(`requests the current receipt once on the active ${mode} call and preserves the provider acknowledgment`, async () => {
      const f = fixture(undefined, 'active_call');
      const connection = f.start(mode === 'client' ? undefined : {
        model: 'decision-model', instructions: 'Place orders', functions: [], resolveCall: sinon.stub()
      });

      try {
        await settled();
        const delegation = f.create.firstCall.args[0].session.delegation;
        f.control({ type: 'session.started', session: { ...session, delegation } });

        const appendReceipt = (id: string, revision: number, confirmation: string) =>
          connection.appendContext('receipt', JSON.stringify({ resourceId: 'cart', revision, confirmation }), 'order', id);

        appendReceipt('receipt-2', 2, 'Five tacos, one without cheese.');
        appendReceipt('receipt-2', 2, 'Five tacos, one without cheese.');
        appendReceipt('late', 1, 'Two tacos.');
        appendReceipt('receipt-3', 3, 'Six tacos, one without <cheese> & sauce.');

        const commands = (f.peer.sendControl as sinon.SinonStub).getCalls().map(call => call.args[0]);
        assert.deepEqual(commands.map(command => [command.type, command.event_id, command.delegation_id]), [
          ['session.instructions.append', 'receipt-2', mode === 'client' ? 'order' : null],
          ['session.instructions.append', 'receipt-3', mode === 'client' ? 'order' : null]
        ]);
        assert(commands[0].content.endsWith('<say>Five tacos, one without cheese.</say>'));
        assert(commands[1].content.endsWith('<say>Six tacos, one without &lt;cheese&gt; &amp; sauce.</say>'));
        assert.deepEqual(f.events.map(event => event.type), ['ready']);

        f.control({ type: 'session.instructions.appended', client_event_id: 'receipt-2' });
        assert.deepEqual(f.events.at(-1), { type: 'ack', commandId: 'receipt-2', commandType: 'session.instructions.appended' });
      } finally {
        f.control({ type: 'session.closed', usage: { seconds: 1 } });
        await connection.close();
      }
    });
  }

  it('sends the hosted tool receipt on the primary RTC connection', async () => {
    const f = fixture();
    const resolveCall = sinon.stub().resolves('verified receipt');
    const connection = f.start({ model: 'decision-model', reasoningEffort: 'low', instructions: 'Place orders',
      functions: [{ name: 'lookup', description: 'Look up an order' }], resolveCall });
    try {
      await settled();
      const delegation = f.create.firstCall.args[0].session.delegation;
      assert(delegation?.type === 'responses');
      assert.equal(delegation.responses.reasoning?.effort, 'low');
      f.control({ type: 'session.started', session: { ...session, delegation } });
      const event = (value: object) => f.control({ type: 'response.event', delegation_id: 'd', event: value });
      event({ type: 'response.created', response: { id: 'r' } });
      event({ type: 'response.output_item.done', item: { type: 'function_call', name: 'lookup', call_id: 'c', arguments: '{}' } });
      event({ type: 'response.completed', response: { id: 'r', status: 'completed' } });
      await settled();
      sinon.assert.calledOnce(resolveCall);
      const sender = f.peer.sendControl as sinon.SinonStub;
      assert.equal(sender.firstCall.args[0].item.output, 'verified receipt');
      assert.equal(sender.secondCall.args[0].type, 'response.create');
      sinon.assert.notCalled(f.observerSend);
    } finally {
      await connection.close();
    }
  });

  it('preserves the media engine discard cause instead of reporting every mute as overload', async () => {
    const f = fixture();
    const connection = f.start();

    await settled();

    try {
      f.discard(240, 'microphone_muted');
      f.discard(480, 'microphone_stale_audio');
      f.discard(720);

      assert.deepEqual(f.events.filter(event => event.type === 'audio_discarded'), [
        {
          type: 'audio_discarded',
          direction: 'input',
          samples: 240,
          reason: 'microphone_muted'
        },
        {
          type: 'audio_discarded',
          direction: 'input',
          samples: 480,
          reason: 'microphone_stale_audio'
        },
        {
          type: 'audio_discarded',
          direction: 'input',
          samples: 720,
          reason: 'microphone_queue_limit'
        },
      ]);
    } finally {
      await connection.close();
    }
  });

  it('never resends an uncertain command after control ownership changes', async () => {
    const f = fixture();
    const connection = f.start();

    await settled();

    f.control({ type: 'session.started', session });
    (f.peer.sendControl as sinon.SinonStub).throws(new Error('uncertain write'));

    try {
      assert.throws(() => connection.appendContext('commentary', 'Verified result', null, 'uncertain'));

      f.observerSend.returns(true);
      connection.appendContext('commentary', 'Verified result', null, 'uncertain');

      sinon.assert.calledOnce(f.peer.sendControl as sinon.SinonStub);
      sinon.assert.calledOnce(f.observerSend);

      connection.appendContext('commentary', 'New revision', null, 'new-command');

      assert.equal(f.observerSend.callCount, 2);

      // Acknowledgment must correlate to a pending ID, and must resolve only once.
      f.control({ type: 'session.commentary.appended', client_event_id: 'new-command' });
      f.control({ type: 'session.commentary.appended', client_event_id: 'new-command' });

      assert.equal(f.events.filter(event => event.type === 'ack' && event.commandId === 'new-command').length, 1);
    } finally {
      f.observerSend.returns(false);

      await connection.close();
    }
  });

  it('hangs up a late successful create after startup was cancelled', async () => {
    const f = fixture();
    let complete!: (value: typeof response) => void;
    f.create.callsFake(() => new Promise(resolve => {
      complete = resolve;
    }) as ReturnType<typeof f.create>);
    const connection = f.start();

    await settled();
    await connection.close();

    complete(response);

    await settled();

    sinon.assert.calledOnce(f.hangup);
    sinon.assert.notCalled(f.attach);

    assert(!f.events.some(event => event.type === 'ready'));
  });

  it('cleans failed observer startup without admitting microphone audio', async () => {
    const f = fixture();
    f.attach.rejects(new Error('sideband unavailable'));
    const connection = f.start();

    await settled();
    await connection.close();

    assert(f.events.some(event => event.type === 'error' && event.code === 'live_rtc_startup_failed'));
    assert(f.events.some(event => event.type === 'error' && event.diagnostic?.stage === 'sideband' && event.recoverable));

    sinon.assert.notCalled(f.peer.acceptAnswer as sinon.SinonStub);
    sinon.assert.calledOnce(f.hangup);
    sinon.assert.calledOnce(f.peer.close as sinon.SinonStub);
  });

  const startupFailures = [
    {
      status: 429,
      code: 'credit_balance_exhausted',
      type: 'insufficient_quota',
      expected: 'live_provider_quota_exhausted',
      retry: false
    },
    {
      status: 429,
      code: 'insufficient_quota',
      expected: 'live_provider_quota_exhausted',
      retry: false
    },
    {
      status: 401,
      code: 'invalid_api_key',
      expected: 'live_provider_authentication_failed',
      retry: false
    },
    {
      status: 403,
      code: 'permission_denied',
      expected: 'live_provider_access_denied',
      retry: false
    },
    {
      status: 400,
      code: 'invalid_request_error',
      expected: 'live_provider_configuration_invalid',
      retry: false
    },
    {
      status: 404,
      code: 'model_not_found',
      expected: 'live_provider_configuration_invalid',
      retry: false
    },
    {
      status: 422,
      code: 'invalid_voice',
      expected: 'live_provider_configuration_invalid',
      retry: false
    },
    {
      status: 429,
      code: 'rate_limit_exceeded',
      expected: 'live_provider_rate_limited',
      retry: true
    },
    {
      status: 503,
      code: 'server_error',
      expected: 'live_rtc_startup_failed',
      retry: true
    },
  ];

  const cases = startupFailures.flatMap(failure => [
    { failure, provider: 'OpenAI', azureDeployment: undefined },
    { failure, provider: 'Azure', azureDeployment: 'private-deployment' }
  ]);
  for (const { failure, provider, azureDeployment } of cases) {
    it(`classifies ${provider} ${failure.status}/${failure.code} without leaking provider details`, async () => {
      const f = fixture();
      f.create.rejects(OpenAI.APIError.generate(failure.status, {
        error: {
          code: failure.code,
          type: failure.type,
          message: 'Sensitive provider response sk-secret-test'
        }
      }, undefined, new Headers()));
      const connection = f.start(undefined, azureDeployment);

      await settled();
      await connection.close();

      const errors = f.events.filter(event => event.type === 'error');

      assert.equal(errors.length, 1);
      assert.equal(errors[0].code, failure.expected);
      assert.equal(errors[0].fatal, true);
      assert.equal(errors[0].recoverable, failure.retry);
      assert.deepEqual(errors[0].diagnostic, { stage: 'create', httpStatus: failure.status });

      assert.doesNotMatch(JSON.stringify(errors), /sk-secret-test|private-deployment/);
      if (failure.expected !== 'live_rtc_startup_failed') {
        assert.ok(errors[0].message.includes(provider));
        if (azureDeployment && failure.expected === 'live_provider_configuration_invalid')
          assert.match(errors[0].message, /deployment/);
      }

      sinon.assert.calledOnce(f.create);
      sinon.assert.notCalled(f.attach);
      sinon.assert.notCalled(f.hangup);
      sinon.assert.notCalled(f.peer.acceptAnswer as sinon.SinonStub);
      sinon.assert.calledOnce(f.peer.close as sinon.SinonStub);
    });
  }
});
