import { ExecutionRun } from "../../domain/models/ExecutionRun.js";

export interface ExecutionRunAppService {
  createRun(run: Partial<ExecutionRun>): Promise<ExecutionRun>;
  createOrGetRun(run: Partial<ExecutionRun> & { idempotencyKey: string }): Promise<{
    run: ExecutionRun;
    created: boolean;
  }>;
  claimRunProcessing(id: string, attempts: number, startedAt: Date): Promise<boolean>;
  updateRunStatus(id: string, status: string, fields?: Partial<ExecutionRun>): Promise<void>;
  getRunById(id: string): Promise<ExecutionRun | null>;
  getRunsByTrigger(triggerKind: string, triggerId: string): Promise<ExecutionRun[]>;
  listQueuedRunsByType(type: string, limit: number): Promise<ExecutionRun[]>;
}
