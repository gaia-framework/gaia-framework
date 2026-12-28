// xAI can still start speaking while the caller's transcript is being
// finalized. Hold those first packets until we know whether the server
// needs to give the answer. Never play an unverified confirmation.
export class SpokenReply {
  private state: 'waiting' | 'play' | 'skip' = 'play';
  private queue: Array<() => void> = [];
  private bytes = 0;

  begin() {
    this.clear();
    this.state = 'waiting';
  }

  resolve(command: boolean) {
    if (this.state !== 'waiting') return;
    this.state = command ? 'skip' : 'play';
    const actions = this.queue;
    this.clear();
    if (!command) for (const action of actions) action();
  }

  receipt() {
    this.clear();
    this.state = 'play';
  }

  output(size: number, action: () => void) {
    if (this.state === 'skip') return;
    if (this.state === 'play') return action();
    this.bytes += size;
    if (this.bytes > 48000 * 6 || this.queue.length > 512) throw new Error('Late voice transcript');
    this.queue.push(action);
  }

  private clear() {
    this.queue = [];
    this.bytes = 0;
  }
}
