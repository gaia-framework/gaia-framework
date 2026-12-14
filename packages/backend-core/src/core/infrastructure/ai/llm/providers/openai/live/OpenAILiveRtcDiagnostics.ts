import type { VoiceMediaPeer, VoiceMediaPeerState } from '../../../../../../domain/ports/speech/VoiceMediaPeer.js';
import type { VoiceConnectionObserver } from '../../../../../../application/services/voice/session/VoiceConnectionDiagnostics.js';

const intervalMs = 15_000;
const states = new Set<VoiceMediaPeerState>(['connected', 'disconnected', 'failed', 'closed']);

function metric(value?: number): number | undefined {
  return value !== undefined && Number.isFinite(value) && value >= 0 ? value : undefined;
}

/** Observes the provider peer only. No polling on the audio path or work awaited by teardown. */
export class OpenAILiveRtcDiagnostics {
  private previous?: VoiceMediaPeerState;
  private changedAt = performance.now();
  private nextSampleAt = 0;
  private timer?: ReturnType<typeof setInterval>;
  private pending = false;
  private stopped = false;
  private transitions = 0;

  constructor(private readonly observe: VoiceConnectionObserver, private readonly peer: VoiceMediaPeer) {}

  state(state: VoiceMediaPeerState): void {
    if (this.stopped || !states.has(state) || state === this.previous)
      return;

    if (this.transitions >= 64) {
      this.stop();
      return;
    }

    const now = performance.now();
    this.observe('voice.provider.rtc.state', {
      status: state,
      elapsedMs: now - this.changedAt,
      recovered: state === 'connected' && this.previous === 'disconnected',
      samplePending: this.pending
    });
    this.transitions++;
    this.previous = state;
    this.changedAt = now;
    if ((state !== 'connected' && state !== 'disconnected') || !this.peer.readNetworkStats)
      return;

    if (!this.timer) {
      this.nextSampleAt = now + intervalMs;
      this.timer = setInterval(() => {
        const tick = performance.now();
        void this.sample(Math.max(0, tick - this.nextSampleAt));
        this.nextSampleAt = tick + intervalMs;
      }, intervalMs);
      this.timer.unref?.();
    }
    void this.sample();
  }

  private async sample(timerLagMs?: number): Promise<void> {
    if (this.stopped || this.pending || !this.peer.readNetworkStats)
      return;

    this.pending = true;
    const transition = this.transitions;
    const start = performance.now();

    // Defer even the native call until the state callback has returned. Discard stale results.
    try {
      await Promise.resolve();
      if (this.stopped || transition !== this.transitions)
        return;

      const stats = await this.peer.readNetworkStats();

      if (this.stopped || transition !== this.transitions)
        return;

      this.observe('voice.provider.rtc.sample', {
        status: this.previous,
        timerLagMs,
        elapsedMs: performance.now() - start,
        available: !!stats,
        packetsReceived: metric(stats?.packetsReceived),
        packetsLost: metric(stats?.packetsLost),
        jitterMs: metric(stats?.jitterMs),
        roundTripTimeMs: metric(stats?.roundTripTimeMs),
        remotePacketsLost: metric(stats?.remotePacketsLost),
        remoteJitterMs: metric(stats?.remoteJitterMs)
      });
    } catch {
      if (!this.stopped && transition === this.transitions)
        this.observe('voice.provider.rtc.sample', { status: this.previous, available: false, timerLagMs });
    } finally {
      this.pending = false;
    }
  }

  stop(): void {
    this.stopped = true;
    clearInterval(this.timer);
  }
}
