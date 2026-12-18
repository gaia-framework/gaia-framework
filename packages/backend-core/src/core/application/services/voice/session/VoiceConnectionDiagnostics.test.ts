import assert from 'node:assert/strict';
import sinon from 'sinon';
import { flushLatencyDiagnostics } from '../../../../../shared/utils/diagnostics/LatencyDiagnostics.js';
import { voiceConnectionObserver } from './VoiceConnectionDiagnostics.js';

describe('Live connection diagnostics', () => {
  const sandbox = sinon.createSandbox();
  const session = { sessionId: 'private-session', epoch: 1 };

  afterEach(() => {
    flushLatencyDiagnostics();
    sandbox.restore();
  });

  function fixture() {
    const logger = {
      isDebugEnabled: sandbox.stub().returns(false),
      info: sandbox.stub(), warn: sandbox.stub(), error: sandbox.stub(), debug: sandbox.stub()
    };
    const metrics = { incrementCounter: sandbox.stub(), recordHistogram: sandbox.stub() };
    const observe = voiceConnectionObserver(logger, session, metrics);
    assert(observe);
    return { observe, logger, metrics };
  }

  it('measures RTC health without debug logging or high-cardinality metric labels', () => {
    const { observe, logger, metrics } = fixture();
    observe('voice.provider.rtc.sample', {
      available: true, packetsReceived: 250, packetsLost: 3, remotePacketsLost: 4,
      jitterMs: 0, remoteJitterMs: 2.5, roundTripTimeMs: 68, timerLagMs: 1.5,
      address: 'private-address', caption: 'private-caption'
    });
    observe('voice.provider.rtc.state', { status: 'connected', recovered: true, elapsedMs: 800 });
    observe('voice.connection.ready', { recovered: true, elapsedMs: 204, transport: 'websocket' });
    flushLatencyDiagnostics();

    assert.deepEqual(metrics.incrementCounter.args, [
      ['voice_rtc_packets_total', 250, { counter: 'packetsReceived' }],
      ['voice_rtc_packets_total', 3, { counter: 'packetsLost' }],
      ['voice_rtc_packets_total', 4, { counter: 'remotePacketsLost' }],
      ['voice_connection_events_total', 1, { stage: 'voice.provider.rtc.state', recovered: true, status: 'connected' }],
      ['voice_connection_events_total', 1, { stage: 'voice.connection.ready', recovered: true }]
    ]);
    assert.deepEqual(metrics.recordHistogram.args, [
      ['voice_rtc_round_trip_ms', 68],
      ['voice_rtc_jitter_ms', 0, { receiver: 'worker' }],
      ['voice_rtc_jitter_ms', 2.5, { receiver: 'provider' }],
      ['voice_worker_timer_lag_ms', 1.5],
      ['voice_rtc_recovery_ms', 800],
      ['voice_connection_ready_ms', 204, { recovered: true }]
    ]);
    sinon.assert.notCalled(logger.debug);
    sinon.assert.calledTwice(logger.info);
  });

  it('counts only positive packet deltas per peer across duplicate, missing and reset counters', () => {
    const { metrics } = fixture();
    const first = voiceConnectionObserver(undefined, session, metrics);
    const next = voiceConnectionObserver(undefined, { ...session, epoch: 2 }, metrics);
    assert(first && next);
    first('voice.provider.rtc.sample', { available: true, packetsReceived: 50, packetsLost: 4 });
    first('voice.provider.rtc.sample', { available: true, packetsReceived: 50, packetsLost: 4 });
    first('voice.provider.rtc.sample', { available: false });
    first('voice.provider.rtc.sample', { available: true, packetsReceived: 52, packetsLost: -1 });
    first('voice.provider.rtc.sample', { available: true, packetsReceived: NaN, packetsLost: 5 });
    first('voice.provider.rtc.sample', { available: true, packetsReceived: 53, packetsLost: 4 });
    first('voice.provider.rtc.sample', { available: true, packetsReceived: 3, packetsLost: 0 });
    next('voice.provider.rtc.sample', { available: true, packetsReceived: 6 });
    assert.deepEqual(metrics.incrementCounter.args.map(([, delta, labels]) => [labels.counter, delta]), [
      ['packetsReceived', 50], ['packetsLost', 4], ['packetsReceived', 2],
      ['packetsLost', 1], ['packetsReceived', 1], ['packetsReceived', 3], ['packetsReceived', 6]
    ]);
  });

  it('reports only the last available sample on a disconnect and clears it across epochs', () => {
    const clock = sandbox.useFakeTimers();
    const { observe, logger } = fixture();
    observe('voice.provider.rtc.sample', { available: true, packetsLost: 1, roundTripTimeMs: 20 });
    clock.tick(150);
    observe('voice.provider.rtc.sample', {
      available: true, packetsLost: 5, jitterMs: 13, remoteJitterMs: 16, timerLagMs: 26,
      address: 'private-address', caption: 'private-caption'
    });
    clock.tick(250);
    observe('voice.provider.rtc.sample', { available: false });
    observe('voice.provider.rtc.state', { status: 'disconnected' });
    const next = voiceConnectionObserver(logger, { ...session, epoch: 2 });
    assert(next);
    next('voice.worker.lease', { status: 'denied' });
    flushLatencyDiagnostics();

    sinon.assert.calledTwice(logger.warn);
    const [, failure] = logger.warn.firstCall.args;
    assert.equal(failure.packetsLost, 5);
    assert.equal(failure.jitterMs, 13);
    assert.equal(failure.remoteJitterMs, 16);
    assert.equal(failure.timerLagMs, 26);
    assert.equal(failure.sampleAgeMs, 250);
    assert.equal(failure.roundTripTimeMs, undefined);
    assert.equal(logger.warn.secondCall.args[1].packetsLost, undefined);
    assert.equal(logger.warn.secondCall.args[1].sampleAgeMs, undefined);
    assert.doesNotMatch(JSON.stringify(logger.warn.args), /private-|sessionId/);
  });

  it('routes ordinary events, failures and detailed traces through the effective logger level', () => {
    const { observe, logger } = fixture();
    observe('voice.provider.rtc.state', { status: 'connected' });
    observe('voice.provider.rtc.closed', { closeRequested: true });
    observe('voice.connection.closing', { disconnected: false });
    observe('voice.connection.replaced', {});
    observe('voice.connection.closed', { finalizationComplete: true, usageComplete: true });
    observe('voice.connection.closed', { finalizationComplete: true, usageComplete: false });
    observe('voice.provider.rtc.closed', { closeRequested: false });
    observe('voice.provider.error', { fatal: true });
    observe('voice.connection.closing', { disconnected: true });
    observe('voice.connection.recovery_failed', {});
    observe('voice.connection.closed', { finalizationComplete: false });
    flushLatencyDiagnostics();

    sinon.assert.notCalled(logger.debug);
    assert.deepEqual(logger.info.args.map(([, event]) => event.stage), ['voice.connection.replaced', 'voice.connection.closed']);
    assert.deepEqual(logger.warn.args.map(([, event]) => event.stage), [
      'voice.connection.closed', 'voice.provider.rtc.closed', 'voice.provider.error', 'voice.connection.closing'
    ]);
    assert.deepEqual(logger.error.args.map(([, event]) => event.stage), ['voice.connection.recovery_failed', 'voice.connection.closed']);
    logger.isDebugEnabled.returns(true);
    observe('voice.provider.rtc.sample', { available: true, packetsReceived: 123, caption: 'private-caption', sessionId: 'private-id',
      reason: 'private-reason', providerStage: 'private-stage', status: 'private-status', userId: 987 });
    flushLatencyDiagnostics();
    sinon.assert.calledOnceWithExactly(logger.debug, 'Latency observation', sinon.match({ packetsReceived: 123 }));
    assert.doesNotMatch(JSON.stringify(logger.debug.args), /private-|sessionId|userId/);
  });

  it('distinguishes managed WebSocket drains and worker failures without logging identifiers or close text', () => {
    const { observe, logger, metrics } = fixture();
    observe('voice.provider.websocket.state', {
      status: 'disconnected', wsCloseCode: 1000, closeRequested: true, message: 'secret'
    });
    observe('voice.provider.websocket.state', { status: 'connected', recovered: true, elapsedMs: 470 });
    observe('voice.provider.websocket.state', { status: 'disconnected', wsCloseCode: 1006, reason: 'secret' });
    observe('voice.provider.error', { reason: 'voice_media_transport_failed', providerStage: 'worker_control' });
    observe('voice.provider.error', { reason: 'google_live_connection', providerStage: 'interaction_resume' });
    flushLatencyDiagnostics();

    assert.equal(logger.info.firstCall.args[1].wsCloseCode, 1000);
    assert.equal(logger.info.lastCall.args[1].elapsedMs, 470);
    assert.equal(logger.warn.firstCall.args[1].wsCloseCode, 1006);
    assert.equal(logger.warn.secondCall.args[1].providerStage, 'worker_control');
    assert.equal(logger.warn.lastCall.args[1].providerStage, 'interaction_resume');
    assert.doesNotMatch(JSON.stringify([logger.info.args, logger.warn.args]), /private-session|secret/);
    assert.doesNotMatch(JSON.stringify(metrics.incrementCounter.args), /wsCloseCode|providerStage|secret/);
  });

  it('keeps Muse transcript and reply failures distinguishable', () => {
    const { observe, logger } = fixture();

    for (const reason of ['meta_live_transcription_failed', 'meta_live_reply_failed', 'meta_live_reply_incomplete']) {
      observe('voice.provider.error', { reason, providerStage: 'muse_stream' });
      flushLatencyDiagnostics();
      assert.equal(logger.warn.lastCall.args[1].reason, reason);
    }
  });

  it('isolates failing metric exporters, level checks and log transports', () => {
    const { observe, logger, metrics } = fixture();
    metrics.incrementCounter.onFirstCall().throws(new Error('metrics down'));
    logger.isDebugEnabled.throws(new Error('missing level'));
    logger.info.throws(new Error('log transport down'));
    observe('voice.connection.ready', {});
    observe('voice.provider.rtc.sample', { available: true, roundTripTimeMs: 13 });
    observe('voice.provider.rtc.state', { status: 'failed' });
    flushLatencyDiagnostics();

    sinon.assert.calledOnce(logger.info);
    sinon.assert.notCalled(logger.debug);
    sinon.assert.calledOnceWithExactly(metrics.recordHistogram, 'voice_rtc_round_trip_ms', 13);
    sinon.assert.calledOnceWithExactly(logger.warn, 'Voice connection', sinon.match({ roundTripTimeMs: 13 }));
  });
});
