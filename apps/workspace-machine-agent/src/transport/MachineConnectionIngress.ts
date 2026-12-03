/** One physical session's accepted callback ledger. Closing admission is synchronous. */
export class MachineConnectionIngress {
  private opened = false;
  private cancelled = false;
  private tail: Promise<void> = Promise.resolve();
  private readonly accepted = new Set<Promise<unknown>>();

  open(): void {
    if (this.cancelled || this.accepted.size) throw new Error('Machine ingress cannot reopen');
    this.opened = true;
  }

  close(): void { this.opened = false; }

  cancel(): void {
    this.close();
    this.cancelled = true;
  }

  get isOpen(): boolean { return this.opened && !this.cancelled; }

  /** Reserve entry before returning to the socket listener, including queued callbacks. */
  accept<T>(operation: () => Promise<T>): Promise<T> {
    if (!this.isOpen) throw new Error('Machine ingress is closed');
    const pending = this.tail.then(() => {
      if (this.cancelled) throw new Error('Machine ingress was cancelled');
      return operation();
    });
    this.accepted.add(pending);
    this.tail = pending.then(() => undefined, () => undefined);
    void pending.then(() => this.accepted.delete(pending), () => this.accepted.delete(pending));

    return pending;
  }

  /** No new entries can appear after close. No callbacks, OS work or receipts are replayed. */
  async drain(): Promise<void> {
    if (this.isOpen) throw new Error('Close machine ingress before drain');
    while (this.accepted.size) await Promise.allSettled(this.accepted);
  }
}
