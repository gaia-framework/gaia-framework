import { copyDirection, type Direction, type StepPhase } from '../../../../utils/voice/companionDirection';
import { gestures } from './library';

export type Step = { phase: StepPhase | 'main'; pose: Direction };
type Phase = 'speaking' | 'attend' | 'idle' | 'busy';

/** One interruptible performance, driven by actual audio playout and render
 * opportunities. Never queue future gestures in the worker or use wall timers. */
export class ReactionSequence {
  private pending: Step[] = [];
  private start = 0;
  private nextAt = 0;
  private lastSpeech?: number;
  private lastFrame?: number;
  private generation = 0;
  private attending = false;

  get hasPending() { return this.pending.length > 0; }

  begin(cue: Direction, now: number, generation: number) {
    this.pending = [];
    for (const step of cue.sequence ?? []) {
      if (step.phase !== 'settle') this.pending.push({ phase: step.phase, pose: copyDirection(step) });
    }
    this.pending.push({ phase: 'main', pose: copyDirection(cue) });
    const end = cue.sequence?.find(step => step.phase === 'settle');
    if (end) this.pending.push({ phase: 'settle', pose: copyDirection(end) });
    this.start = this.nextAt = now;
    this.generation = generation;
    this.lastFrame = this.lastSpeech = undefined;
    this.attending = false;
  }

  advance(now: number, generation: number, phase: Phase): Step | undefined {
    if (!this.pending.length) return;
    const gap = now - (this.lastFrame ?? this.start);
    if (generation !== this.generation || gap > 1600 || (this.lastFrame !== undefined && phase === 'attend' && !this.attending)) {
      this.pending = [];
      return;
    }
    this.lastFrame = now;
    this.attending = phase === 'attend';
    if (phase === 'speaking') this.lastSpeech = now;
    if (now < this.nextAt) return;
    const step = this.pending[0];
    if (step.phase === 'settle') {
      // Keep the main expression across a breath. The cue can also arrive
      // without audible playback (muted speaker or a text-only reply).
      if (phase === 'busy' && now - this.start < 4500) return;
      if (this.lastSpeech !== undefined && now - this.lastSpeech < 380) return;
    }
    this.pending.shift();
    const speaking = this.lastSpeech !== undefined;
    if (step.phase === 'main') {
      const duration = gestures[step.pose.gesture][2];
      // Allow complete clips (especially takeoff, landing and prop removal).
      this.nextAt = now + duration * 1000 + 200;
    } else this.nextAt = now + (step.phase === 'lead' ? speaking ? 490 : 650 : speaking ? 540 : 720);
    return step;
  }
}
