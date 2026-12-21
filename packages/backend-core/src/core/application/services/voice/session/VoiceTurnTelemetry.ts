import type { VoiceMetrics } from './VoiceConnectionDiagnostics.js';

type Anchor = 'transcript' | 'submission';
type Activity = 'audio' | 'playback' | 'delegation' | 'caption' | 'acknowledgement';

interface Observation {
  anchor: Anchor;
  started: number;
  commandId?: string;
  seen: Set<Activity>;
}

/** Local monotonic intervals only. Audio after submission is not proof of a spoken result. */
export class VoiceTurnTelemetry {
  private observation?: Observation;
  private readonly last = { pcm: 0, rtc: 0 };

  constructor(private readonly metrics: VoiceMetrics, private readonly now = () => performance.now()) {}

  start(anchor: Anchor, commandId?: string): void {
    this.observation = { anchor, commandId, started: this.now(), seen: new Set() };
  }

  interrupt(): void {
    this.observation = undefined;
    try {
      this.metrics.incrementCounter('voice_interruptions_total');
    } catch { /* Diagnostics never interrupt a call. */ }
  }

  activity(activity: Activity, commandId?: string): void {
    const observation = this.observation;
    if (!observation || observation.seen.has(activity)) return;
    if (commandId && commandId !== observation.commandId) return;

    const elapsed = this.now() - observation.started;
    if (elapsed > 120_000) {
      this.observation = undefined;
      return;
    }

    observation.seen.add(activity);
    try {
      this.metrics.recordHistogram('voice_turn_latency_ms', elapsed, {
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
