import type { LoggerService } from "../../../../core/domain/ports/services/LoggerService.js";
import type { ScheduledTaskWakeupScheduler } from "../../../../core/domain/ports/services/scheduling/ScheduledTaskWakeupScheduler.js";

export class WatcherWakeups {
  private publishing = false;
  private stopped = false;
  private pending?: { id: string; at: Date };

  constructor(readonly scheduler: ScheduledTaskWakeupScheduler, private readonly logger: LoggerService) {}

  async start(sweep: () => Promise<void>): Promise<void> {
    this.stopped = false;
    await this.scheduler.start(sweep);
  }

  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    this.pending = undefined;
    await this.scheduler.stop();
  }

  request(id: string, at: Date): void {
    if (this.stopped) return;
    // Every wake sweeps SQL. One pending earliest wake is enough even while Redis reconnects.
    if (!this.pending || at < this.pending.at) this.pending = { id, at };
    if (!this.publishing) void this.publish();
  }

  private async publish(): Promise<void> {
    this.publishing = true;
    try {
      while (this.pending) {
        const { id, at } = this.pending;
        this.pending = undefined;
        await this.scheduler.upsertTask({ id: `watcher-${id}-${at.getTime()}`, nextTriggerAt: at });
      }
    } catch (error) {
      this.logger.warn("[Watchers] Wakeup unavailable. SQL still owns the pending work.", {
        category: error instanceof Error ? error.name : "unknown_error",
      });
    } finally {
      this.publishing = false;
    }
  }
}
