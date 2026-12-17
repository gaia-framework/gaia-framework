import type { PlaybackResult } from './WebAudioPlayer';

interface Reply {
  id?: string;
  entry?: string;
  ended?: boolean;
  interrupted?: boolean;
  failed?: boolean;
}

/**
 * Response and entry IDs have separate lifetimes on a gateway socket.
 * Starting a new reply must not discard queued speech from an earlier one.
 */
export class RealtimePlayback {
  private reply: Reply = {};
  private readonly retired = new Set<string>();
  private readonly interruptedEntries = new Set<string>();
  private readonly continuations = new Set<string>();

  observe(id?: string) {
    if (id && this.retired.has(id)) return false;
    if (id && this.reply.id === id) return !this.reply.ended;
    if (this.reply.interrupted || this.reply.ended || (id && this.reply.id)) {
      if (this.reply.id) this.retired.add(this.reply.id);
      this.reply = {};
    }
    if (id) this.reply.id = id;
    return true;
  }

  complete(id?: string) {
    // A tool-only response may have neither response.created nor audio.
    if (this.observe(id)) this.reply.ended = true;
  }

  entry(id?: string) {
    if (!id || this.interruptedEntries.has(id)) return;
    // Tool metadata may arrive after response.done but before its wait.
    if (this.reply.interrupted || (!this.reply.id && this.reply.ended)) this.observe();
    this.reply.entry = id;
  }

  acceptsEntry(id?: string) {
    return !id || !this.interruptedEntries.has(id);
  }

  interruptEntry(id?: string) {
    if (!id || !this.acceptsEntry(id)) return false;
    this.interruptedEntries.add(id);
    return this.reply.entry === id && !this.reply.interrupted && this.interrupt();
  }

  interrupt(id?: string) {
    // A delayed failure must not silence a different reply.
    if (id && (this.retired.has(id) || (this.reply.id && this.reply.id !== id))) {
      this.retired.add(id);
      return false;
    }
    if (id) this.retired.add(id);
    if (this.reply.id) this.retired.add(this.reply.id);
    if (this.reply.entry) this.interruptedEntries.add(this.reply.entry);
    this.reply.interrupted = true;
    return true;
  }

  schedule(id: string | undefined, play: () => Promise<boolean>) {
    if (!this.observe(id)) return;
    const reply = this.reply;
    void Promise.resolve(play()).then(scheduled => {
      if (!scheduled) reply.failed = true;
    });
  }

  async receipt(
    continuation: string,
    id: string | undefined,
    wait: () => Promise<PlaybackResult>,
    reason?: string,
  ) {
    if (this.continuations.has(continuation)) return;
    this.continuations.add(continuation);
    // A new owner decision is separate from a previous interrupted utterance.
    if (!id && reason === 'approval_decision_cue' && this.reply.interrupted) this.observe();
    const reply = this.reply;
    if (id && (this.retired.has(id) || (reply.id && id !== reply.id))) return 'cancelled';
    const result = await wait();
    return result === 'completed' && this.reply === reply && !reply.failed && !reply.interrupted
      ? 'completed' : 'cancelled';
  }
}
