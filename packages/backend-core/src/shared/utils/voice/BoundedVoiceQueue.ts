export interface VoiceQueueTiming {
  count: number;
  rejectedCount: number;
  pendingBytes: number;
  maxPendingBytes: number;
  maxWaitMs: number;
  workMs: number;
}

/** A single consumer keeps slow archival I/O off the interactive audio path. */
export class BoundedVoiceQueue {
  private tail: Promise<void> = Promise.resolve();
  private pendingBytes = 0;
  private stopped = false;
  private observedAt = performance.now();
  private timing: VoiceQueueTiming = {
    count: 0,
    rejectedCount: 0,
    pendingBytes: 0,
    maxPendingBytes: 0,
    maxWaitMs: 0,
    workMs: 0
  };

  constructor(
    private readonly maxBytes: number,
    private readonly failed: (error: unknown) => void,
    private readonly observe?: (timing: VoiceQueueTiming) => void
  ) {}

  enqueue(bytes: number, work: () => Promise<void>): boolean {
    if (this.stopped || this.pendingBytes + bytes > this.maxBytes) {
      if (this.observe) {
        this.timing.rejectedCount++;
        this.report(true);
      }

      return false;
    }

    this.pendingBytes += bytes;
    const queued = this.observe ? performance.now() : 0;

    if (this.observe)
      this.timing.maxPendingBytes = Math.max(this.timing.maxPendingBytes, this.pendingBytes);

    this.tail = this.tail.then(this.observe ? async () => {
      const started = this.observe ? performance.now() : 0;

      if (this.observe) {
        this.timing.maxWaitMs = Math.max(this.timing.maxWaitMs, started - queued);
        this.timing.maxPendingBytes = Math.max(this.timing.maxPendingBytes, this.pendingBytes);
      }
      try {
        await work();
      }
      finally {
        this.timing.count++;
        this.timing.workMs += performance.now() - started;
      }
    } : work).catch(error => {
      this.stopped = true;
      this.failed(error);
    }).finally(() => {
      this.pendingBytes -= bytes;
      this.report();
    });

    return true;
  }

  private report(force = false): void {
    if (!this.observe || !force && performance.now() - this.observedAt < 1000)
      return;
    if (!this.timing.count && !this.timing.rejectedCount)
      return;

    try {
      this.observe({ ...this.timing, pendingBytes: this.pendingBytes });
    }
    catch { /* An observer must never stop the queue. */ }

    this.timing = {
      count: 0,
      rejectedCount: 0,
      pendingBytes: 0,
      maxPendingBytes: 0,
      maxWaitMs: 0,
      workMs: 0
    };
    this.observedAt = performance.now();
  }

  get sizeBytes(): number {
    return this.pendingBytes;
  }

  stop(): void {
    this.stopped = true;
  }

  async drain(): Promise<void> {
    await this.tail;

    this.report(true);
  }
}
