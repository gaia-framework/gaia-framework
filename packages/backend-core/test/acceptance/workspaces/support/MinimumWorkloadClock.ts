export interface WorkloadClockSource { wallNow(): number; monotonicNow(): bigint }

/** Qualification waits for both clocks; a wall-clock slew cannot shorten the original workload. */
export class MinimumWorkloadClock {
  private readonly startedAt: number;
  private readonly monotonicStart: bigint;

  constructor(private readonly durationMs: number, private readonly source: WorkloadClockSource = {
    wallNow: () => Date.now(), monotonicNow: () => process.hrtime.bigint(),
  }) {
    if (!Number.isSafeInteger(durationMs) || durationMs < 1) throw new Error('Invalid minimum workload duration');
    this.startedAt = source.wallNow();
    this.monotonicStart = source.monotonicNow();
  }

  get startedAtIso(): string { return new Date(this.startedAt).toISOString(); }

  remainingMs(): number {
    return Math.ceil(Math.max(0, this.durationMs - (this.source.wallNow() - this.startedAt),
      this.durationMs - Number(this.source.monotonicNow() - this.monotonicStart) / 1_000_000));
  }

  snapshot(): { startedAt: string; finishedAt: string; elapsedMs: number; monotonicMs: number } {
    const finishedAt = this.source.wallNow();
    return { startedAt: this.startedAtIso, finishedAt: new Date(finishedAt).toISOString(), elapsedMs: finishedAt - this.startedAt,
      monotonicMs: Number(this.source.monotonicNow() - this.monotonicStart) / 1_000_000 };
  }
}
