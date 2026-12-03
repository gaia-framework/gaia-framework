import type { VoiceIdentity, VoiceImageReceipt } from '../../../../domain/models/voice/VoiceSession.js';

type Stage = 'input_accepted' | 'context_sent' | 'provider_acknowledged' | 'first_caption'
  | 'first_audio' | 'playback_progress' | 'observation_ended';

type Observation = {
  receipt: VoiceImageReceipt;
  seen: Set<Stage>;
  played: number;
  energy: number
};

/** Observations after a receipt, not semantic attribution of audio to that receipt. Never gates work. */
export class VoiceReceiptTelemetry {
  private readonly pending = new Map<string, Observation>();
  private played = 0;
  private energy = 0;

  constructor(
    private readonly identity: VoiceIdentity,
    private readonly publish: (sample: Record<string, unknown>) => void,
    private readonly now: () => number = Date.now
  ) {}

  get observing(): boolean {
    return this.pending.size > 0;
  }

  track(receipt: VoiceImageReceipt): void {
    this.prune();

    if (receipt.epoch !== this.identity.epoch || this.pending.has(receipt.commandId))
      return;
    if (this.pending.size >= 32)
      this.end(this.pending.keys().next().value!, 'capacity');

    const observation = {
      receipt,
      seen: new Set<Stage>(),
      played: this.played,
      energy: this.energy
    };
    this.pending.set(receipt.commandId, observation);
    this.mark(observation, 'input_accepted', receipt.acceptedAt, { attemptedAt: receipt.attemptedAt });
  }

  sent(commandId: string): void {
    this.command(commandId, 'context_sent');
  }

  acknowledged(commandId: string): void {
    this.command(commandId, 'provider_acknowledged');
  }

  private command(commandId: string, stage: Stage): void {
    this.prune();
    const observation = this.pending.get(commandId);

    if (observation)
      this.mark(observation, stage);
  }

  activity(stage: 'first_caption' | 'first_audio', details: Record<string, unknown> = {}, commandId?: string): void {
    this.prune();

    for (const [id, observation] of this.pending) {
      if (observation.seen.has('context_sent') && (!commandId || commandId === id))
        this.mark(observation, stage, this.now(), details);
    }
  }

  playback(kind: 'pcm' | 'rtc', counter: number, audible: boolean): void {
    this.prune();

    if (!Number.isFinite(counter))
      return;

    const previous = kind === 'pcm' ? this.played : this.energy;

    if (kind === 'pcm')
      this.played = counter; else
      this.energy = counter;

    for (const observation of this.pending.values()) {
      if (counter < (kind === 'pcm' ? observation.played : observation.energy)) {
        if (kind === 'pcm')
          observation.played = counter; else
          observation.energy = counter;

        continue;
      }

      if (!observation.seen.has('context_sent') || !audible)
        continue;

      if (counter > previous && counter > (kind === 'pcm' ? observation.played : observation.energy)) {
        this.mark(observation, 'playback_progress', this.now(), { provenance: kind === 'pcm' ? 'client_pcm_report' : 'client_rtc_track_statistics' });
      }
    }
  }

  close(reason: string): void {
    for (const id of this.pending.keys())
      this.end(id, reason);
  }

  private prune(): void {
    for (const [id, observation] of this.pending) {
      if (this.now() - observation.receipt.attemptedAt > 120_000)
        this.end(id, 'observation_timeout');
    }
  }

  private end(id: string, reason: string): void {
    const observation = this.pending.get(id);

    if (!observation)
      return;

    this.mark(observation, 'observation_ended', this.now(), { reason, observedStages: [...observation.seen] });
    this.pending.delete(id);
  }

  private mark(observation: Observation, stage: Stage, at = this.now(), details: Record<string, unknown> = {}): void {
    if (observation.seen.has(stage))
      return;

    observation.seen.add(stage);
    this.publish({
      sessionId: this.identity.sessionId,
      epoch: this.identity.epoch,
      generation: this.identity.generation,
      messageId: observation.receipt.messageId,
      commandId: observation.receipt.commandId,
      stage,
      at,
      sinceInputAcceptedMs: Math.max(0, at - observation.receipt.acceptedAt),
      attribution: 'post_receipt_activity_not_semantic_attribution',
      ...details
    });
  }
}
