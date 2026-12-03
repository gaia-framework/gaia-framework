import { injectable, inject } from "inversify";
import { ExecutionRunRepository } from "../../domain/ports/repositories/ExecutionRunRepository.js";
import { ExecutionRunAppService } from "./ExecutionRunAppService.js";
import { ExecutionRun } from "../../domain/models/ExecutionRun.js";
import { ExecutionRunTypes } from "../../infrastructure/di/types.js";

@injectable()
export class ExecutionRunAppServiceImpl implements ExecutionRunAppService {
  constructor(
    @inject(ExecutionRunTypes.ExecutionRunRepository) private readonly repo: ExecutionRunRepository
  ) {}

  createRun(run: Partial<ExecutionRun>): Promise<ExecutionRun> {
    return this.repo.createRun(run);
  }

  createOrGetRun(run: Partial<ExecutionRun> & { idempotencyKey: string }) {
    return this.repo.createOrGetRun(run);
  }

  claimRunProcessing(id: string, attempts: number, startedAt: Date): Promise<boolean> {
    return this.repo.claimRunProcessing(id, attempts, startedAt);
  }

  updateRunStatus(id: string, status: string, fields?: Partial<ExecutionRun>): Promise<void> {
    return this.repo.updateRunStatus(id, status, fields);
  }

  getRunById(id: string): Promise<ExecutionRun | null> {
    return this.repo.getRunById(id);
  }

  getRunsByTrigger(triggerKind: string, triggerId: string): Promise<ExecutionRun[]> {
    return this.repo.getRunsByTrigger(triggerKind, triggerId);
  }

  listQueuedRunsByType(type: string, limit: number): Promise<ExecutionRun[]> {
    return this.repo.listQueuedRunsByType(type, limit);
  }
}
