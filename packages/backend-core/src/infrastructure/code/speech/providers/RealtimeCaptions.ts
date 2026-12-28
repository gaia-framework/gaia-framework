// A delayed recognition failure must not discard a more recent caption.
export class RealtimeCaptions {
  private readonly entries = new Map<string, { order: number; done: boolean }>();
  private sequence = 0;
  private completed = 0;

  start(id?: string) {
    if (!id || this.entries.has(id)) return;
    if (this.entries.size >= 1024) this.entries.delete(this.entries.keys().next().value!);
    this.entries.set(id, { order: ++this.sequence, done: false });
  }

  accept(id?: string, failed = false) {
    if (!id) return true;
    this.start(id);
    const entry = this.entries.get(id)!;
    if (entry.done) return false;
    entry.done = true;
    if (failed && entry.order < this.completed) return false;
    this.completed = Math.max(this.completed, entry.order);
    return true;
  }
}
