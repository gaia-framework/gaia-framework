import { Response } from "express";
import { inject } from "inversify";
import type { ExecutionRun } from "../../domain/models/ExecutionRun.js";
import { ExecutionRunAppService } from "../../application/services/ExecutionRunAppService.js";
import { AuthenticatedRequest } from "../../../../shared/types/authTypes.js";
import { ExecutionRunTypes } from "../di/types.js";

// Keep worker state and provider diagnostics inside the execution service.
function toExecutionRunStatus(run: ExecutionRun) {
  return {
    id: run.id,
    type: run.type,
    status: run.status,
    attempts: run.attempts,
    triggerKind: run.triggerKind,
    triggerId: run.triggerId,
    createdAt: run.createdAt,
    updatedAt: run.updatedAt,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
  };
}

export class ExecutionRunController {
  constructor(
    @inject(ExecutionRunTypes.ExecutionRunAppService) private readonly executionRunAppService: ExecutionRunAppService
  ) {}

  async getExecutionRun(req: AuthenticatedRequest, res: Response) {
    const runId = req.params.runId;
    if (typeof runId !== "string" || !runId) {
      return res.status(400).json({ error: "Missing runId parameter" });
    }

    const run = await this.executionRunAppService.getRunById(runId);
    if (!run) {
      return res.status(404).json({ error: "Execution run not found" });
    }
    return res.json({ run: toExecutionRunStatus(run) });
  }

  async getRunsByTrigger(req: AuthenticatedRequest, res: Response) {
    const { triggerKind, triggerId } = req.query;
    if (typeof triggerKind !== "string" || !triggerKind || typeof triggerId !== "string" || !triggerId) {
      return res.status(400).json({ error: "Missing triggerKind or triggerId" });
    }
    const runs = await this.executionRunAppService.getRunsByTrigger(triggerKind, triggerId);
    return res.json({ runs: runs.map(toExecutionRunStatus) });
  }
}