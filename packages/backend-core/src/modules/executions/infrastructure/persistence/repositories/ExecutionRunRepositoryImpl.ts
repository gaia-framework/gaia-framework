import { ExecutionRunRepository } from "../../../domain/ports/repositories/ExecutionRunRepository.js";
import { ExecutionRunDao } from "../dao/ExecutionRunDao.js";
import { ExecutionRun } from "../../../domain/models/ExecutionRun.js";
import { inject } from "inversify";
import { ExecutionRunTypes } from "../../di/types.js";

export class ExecutionRunRepositoryImpl implements ExecutionRunRepository {
  constructor(@inject(ExecutionRunTypes.ExecutionRunDao) private readonly dao: ExecutionRunDao) {}

  createRun(run: Partial<ExecutionRun>): Promise<ExecutionRun> {
    return this.dao.createRun(run);
  }

  createOrGetRun(run: Partial<ExecutionRun> & { idempotencyKey: string }) {
    return this.dao.createOrGetRun(run);
  }

  claimRunProcessing(id: string, attempts: number, startedAt: Date): Promise<boolean> {
    return this.dao.claimRunProcessing(id, attempts, startedAt);
  }

  updateRunStatus(id: string, status: string, fields?: Partial<ExecutionRun>): Promise<void> {
    return this.dao.updateRunStatus(id, status, fields);
  }

  getRunById(id: string): Promise<ExecutionRun | null> {
    return this.dao.getRunById(id);
  }

  getRunsByTrigger(triggerKind: string, triggerId: string): Promise<ExecutionRun[]> {
    return this.dao.getRunsByTrigger(triggerKind, triggerId);
  }

  listQueuedRunsByType(type: string, limit: number): Promise<ExecutionRun[]> {
    return this.dao.listQueuedRunsByType(type, limit);
  }
}
