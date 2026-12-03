import { Response } from "express";
import { inject } from "inversify";
import { ExecutionRunAppService } from "../../application/services/ExecutionRunAppService.js";
import { AuthenticatedRequest } from "../../../../shared/types/authTypes.js";
import { ExecutionRunTypes } from "../di/types.js";

export class ExecutionRunController {
  constructor(
    @inject(ExecutionRunTypes.ExecutionRunAppService) private readonly executionRunAppService: ExecutionRunAppService
  ) {}

  async getExecutionRun(req: AuthenticatedRequest, res: Response) {
    const runId = req.params.runId;
    if (!runId) {
      return res.status(400).json({ error: "Missing runId parameter" });
    }

    const run = await this.executionRunAppService.getRunById(runId as string);
    if (!run) {
      return res.status(404).json({ error: "Execution run not found" });
    }
    return res.json({ run });
  }

  async getRunsByTrigger(req: AuthenticatedRequest, res: Response) {
    const { triggerKind, triggerId } = req.query;
    if (!triggerKind || !triggerId) {
      return res.status(400).json({ error: "Missing triggerKind or triggerId" });
    }
    const runs = await this.executionRunAppService.getRunsByTrigger(triggerKind as string, triggerId as string);
    return res.json({ runs });
  }
}