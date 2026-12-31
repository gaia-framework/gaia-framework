import { inject, injectable } from "inversify";
import { RunEventRepository } from "../../../../domain/ports/repositories/runs/RunEventRepository.js";
import { RunEvent } from "../../../../domain/models/runs/RunEvent.js";
import { RunEventDao } from "../../dao/RunEventDao.js";
import CoreTypes from "../../../di/types.js";

@injectable()
export class RunEventRepositoryImpl implements RunEventRepository {
  constructor(
    @inject(CoreTypes.RunEventDao) private readonly runEventDao: RunEventDao
  ) {}

  async getLatestSequence(runId: string): Promise<number> {
    if (this.runEventDao.getLatestSequence) return this.runEventDao.getLatestSequence(runId);

    const events = await this.runEventDao.list(runId);
    return events.reduce((latest, event) => Math.max(latest, event.sequence), 0);
  }

  async findById(runId: string, eventId: string): Promise<RunEvent | null> {
    if (this.runEventDao.findById) return this.runEventDao.findById(runId, eventId);
    return (await this.runEventDao.list(runId)).find(event => event.id === eventId) ?? null;
  }

  get appendOnce() {
    return this.runEventDao.appendOnce?.bind(this.runEventDao);
  }

  get appendForPendingApproval() {
    return this.runEventDao.appendForPendingApproval?.bind(this.runEventDao);
  }

  append(event: RunEvent) { return this.runEventDao.append(event); }
  appendMany(events: RunEvent[]) { return this.runEventDao.appendMany(events); }
  list(runId: string, afterSequence?: number) { return this.runEventDao.list(runId, afterSequence); }
  deleteTerminalRunEventsOlderThan(cutoff: Date, limit: number) {
    return this.runEventDao.deleteTerminalRunEventsOlderThan(cutoff, limit);
  }
}
