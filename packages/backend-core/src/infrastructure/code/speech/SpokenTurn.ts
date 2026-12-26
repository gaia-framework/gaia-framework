import { voiceCommand } from './VoiceDelegation.js';

// Some providers finalize each sentence independently, even during one
// microphone turn. Give the caller time to add a constraint to an instruction.
// Never join two partial phrases into an approval.
export class SpokenTurn {
  private pending = '';
  private timer?: ReturnType<typeof setTimeout>;
  private speaking = false;

  constructor(private readonly deliver: (text: string) => void) {}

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
    this.schedule();
  }

  private schedule() {
    clearTimeout(this.timer);
    if (this.speaking) return;
    this.timer = setTimeout(() => {
      const text = this.pending;
      this.pending = '';
      this.deliver(text);
    }, 2800);
  }

  close() {
    clearTimeout(this.timer);
    const remaining = this.pending;
    this.pending = '';
    return remaining;
  }
}
