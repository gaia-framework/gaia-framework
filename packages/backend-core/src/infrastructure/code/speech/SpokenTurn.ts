import { isAnswerPrefix, voiceCommand } from './VoiceDelegation.js';

// A provider can finish "Code answer" before the caller chooses an option.
// Wait only for this unfinished phrase, never for a tool approval or normal speech.
const answerContinuationMs = 18_000;

// Only an incomplete answer gets extra time. A continuation beyond the
// normal speech boundary must be read back before it can become a draft.
export class AnswerPause {
  private started?: { cursor: number; prefixAt?: number; continuedAt?: number };

  constructor(private readonly cursor?: () => number | undefined) {}

  get waiting() {
    return this.started?.prefixAt !== undefined;
  }

  track(text: string) {
    if (!this.started) {
      const cursor = this.cursor?.();
      if (cursor === undefined || !text.trim()) return;
      this.started = { cursor };
    }
    if (isAnswerPrefix(text)) this.started.prefixAt ??= Date.now();
    else if (this.waiting) this.started.continuedAt ??= Date.now();
  }

  separate(prior: string, delta: string) {
    return (
      this.started?.prefixAt !== undefined &&
      Date.now() - this.started.prefixAt >= 1000 &&
      isAnswerPrefix(prior) &&
      !/\s$/.test(prior) &&
      /^\S/u.test(delta)
    );
  }

  reset() {
    this.started = undefined;
  }

  finish(text: string, normalMs: number) {
    const start = this.started;
    this.reset();
    if (!start) return;
    if (start.cursor !== this.cursor?.()) return start.cursor;
    if (start.prefixAt === undefined || isAnswerPrefix(text)) return;
    const command = voiceCommand(text);
    if (command?.kind !== 'answer' || voiceCommand(command.value)) return start.cursor;
    if ((start.continuedAt ?? Date.now()) - start.prefixAt >= normalMs) return start.cursor;
  }

  delay(text: string, normalMs: number) {
    return this.waiting && isAnswerPrefix(text) ? answerContinuationMs : normalMs;
  }
}

// Some providers finalize each sentence independently, even during one
// microphone turn. Give the caller time to add a constraint to an instruction.
// Never join two partial phrases into an approval.
export class SpokenTurn {
  private pending = '';
  private timer?: ReturnType<typeof setTimeout>;
  private speaking = false;

  private readonly pause: AnswerPause;

  constructor(
    private readonly deliver: (text: string, pausedAnswerCursor?: number) => void,
    cursor?: () => number | undefined,
  ) {
    this.pause = new AnswerPause(cursor);
  }

  get awaitingAnswer() {
    return this.pause.waiting;
  }

  get busy() {
    return this.speaking || !!this.pending;
  }

  activity(speaking: boolean) {
    if (this.speaking === speaking) return;
    this.speaking = speaking;
    if (this.pending) this.schedule();
  }

  caption(text: string) {
    const utterance = text.trim();
    if (!utterance) return;
    if (!this.pending && !/^(?:gaia[\s,]+)?code\b/i.test(utterance) && !voiceCommand(utterance)) {
      this.deliver(utterance);
      return;
    }
    if (this.pending.length + utterance.length > 64_000) throw new Error('Voice transcript too long');
    this.pending += (this.pending ? ' ' : '') + utterance;
    this.pause.track(this.pending);
    this.schedule();
  }

  private schedule() {
    clearTimeout(this.timer);
    if (this.speaking) return;
    this.timer = setTimeout(
      () => {
        const text = this.pending;
        this.pending = '';
        this.deliver(text, this.pause.finish(text, 2800));
      },
      this.pause.delay(this.pending, 2800),
    );
  }

  close() {
    clearTimeout(this.timer);
    const remaining = this.pending;
    this.pause.reset();
    this.pending = '';
    return remaining;
  }
}
