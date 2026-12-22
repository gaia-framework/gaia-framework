import type { VoiceMetrics } from './VoiceConnectionDiagnostics.js';

export type VoiceDeliveryObserver = (status: 'submitted' | 'playback_progress' | 'interrupted' |
  'observation_replaced' | 'observation_expired' | 'session_ended') => void;

type Anchor = 'transcript' | 'submission';
type Activity = 'audio' | 'playback' | 'delegation' | 'caption' | 'acknowledgement';

interface Observation {
  anchor: Anchor;
  started: number;
  commandId?: string;
  observer?: VoiceDeliveryObserver;
  seen: Set<Activity>;
}

/** Local monotonic intervals only. Audio after submission is not proof of a spoken result. */
export class VoiceTurnTelemetry {
  private observation?: Observation;
  private readonly last = { pcm: 0, rtc: 0 };

  constructor(private readonly metrics: VoiceMetrics | undefined, private readonly now = () => performance.now()) {}

  start(anchor: Anchor, commandId?: string, observer?: VoiceDeliveryObserver): void {
    this.finish('observation_replaced');
    this.observation = { anchor, commandId, observer, started: this.now(), seen: new Set() };
    try { observer?.('submitted'); } catch { /* Never retry a submitted task. */ }
  }

  private finish(status: Parameters<VoiceDeliveryObserver>[0]) {
    const current = this.observation;
    if (!current?.observer) return;

    const notify = current.observer;
    current.observer = undefined;
    try {
      notify(this.now() - current.started > 120_000 ? 'observation_expired' : status);
    } catch { /* Observations do not affect playback. */ }
  }

  close() {
    this.finish('session_ended');
    this.observation = undefined;
  }

  interrupt(): void {
    this.finish('interrupted');
    this.observation = undefined;
    try {
      this.metrics?.incrementCounter('voice_interruptions_total');
    } catch { /* Diagnostics never interrupt a call. */ }
  }

  activity(activity: Activity, commandId?: string): void {
    const observation = this.observation;
    if (!observation || observation.seen.has(activity)) return;
    if (commandId && commandId !== observation.commandId) return;

    const elapsed = this.now() - observation.started;
    if (elapsed > 120_000) {
      this.finish('observation_expired');
      this.observation = undefined;
      return;
    }

    observation.seen.add(activity);
    if (activity === 'playback') this.finish('playback_progress');
    try {
      this.metrics?.recordHistogram('voice_turn_latency_ms', elapsed, {
        stage: observation.anchor + '_to_' + activity,
      });
    } catch { /* Diagnostics never interrupt a call. */ }
  }

  audio(pcm: Uint8Array): void {
    if (this.observation && !this.observation.seen.has('audio') && pcm.some(byte => byte !== 0))
      this.activity('audio');
  }

  playback(kind: 'pcm' | 'rtc', value: number, audible: boolean): void {
    if (!Number.isFinite(value)) return;
    if (audible && value > this.last[kind]) this.activity('playback');
    this.last[kind] = value;
  }
}
