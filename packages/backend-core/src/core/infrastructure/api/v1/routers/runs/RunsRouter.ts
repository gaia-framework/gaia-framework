import { AgentTeamsController } from '../../controllers/subagents/AgentTeamsController.js';
import { SubagentsController } from '../../controllers/subagents/SubagentsController.js';
import { respondWithDirection } from '../../controllers/CompanionDecisionHttp.js';
import { RunCompanionRequestSchema } from '../../requests/runs/RunCompanionRequestSchema.js';
import { RunCompanionService } from '../../../../../application/services/runs/RunCompanionService.js';
import express from "express";
import { inject, injectable } from "inversify";
import CoreTypes from "../../../../di/types.js";
import { RunsController } from "../../controllers/runs/RunsController.js";

@injectable()
export class RunsRouter {
  public router = express.Router();

  constructor(
    @inject(CoreTypes.RunsController) private readonly runsController: RunsController,
    @inject(CoreTypes.SubagentsController) private readonly subagents: SubagentsController,
    @inject(RunCompanionService) private readonly companion: RunCompanionService,
    @inject(AgentTeamsController) private readonly teams: AgentTeamsController,
  ) {
    this.initializeRoutes();
  }

  private initializeRoutes() {
    this.router.get('/conversations/:conversationId/inspection',
      (req, res) => this.runsController.inspectConversation(req, res));
    this.router.get('/experience/config', (req, res) => this.runsController.getExperienceConfig(req, res));
    this.router.post('/experience', (req, res) => this.runsController.recordExperience(req, res));
    this.router.post('/:runId/feedback', (req, res) => this.runsController.rateRun(req, res));
    this.router.get('/:runId/inspection/sample', (req, res) => this.runsController.getRunInspection(req, res, true));

    this.router.post('/:runId/companion/decisions', (req, res) => {
      void respondWithDirection(req, res, RunCompanionRequestSchema, 'run',
        (userId, input, signal) => this.companion.decide(req.params.runId, userId, input, signal));
    });
    this.router.get('/:runId/team', (req, res, next) => this.teams.handle('get', req, res, next));
    this.router.post('/:runId/team', (req, res, next) => this.teams.handle('plan', req, res, next));
    this.router.post('/:runId/team/edits', (req, res, next) => this.teams.handle('edit', req, res, next));
    this.router.get('/:runId/team/events', (req, res, next) => this.teams.handle('events', req, res, next));
    this.router.get('/:runId/team/tasks/:key', (req, res, next) => this.teams.handle('task', req, res, next));
    this.router.post('/:runId/team/tasks/:key/attempts', (req, res, next) => this.teams.handle('assign', req, res, next));
    this.router.post('/:runId/team/tasks/:key/decisions', (req, res, next) => this.teams.handle('decide', req, res, next));
    this.router.post('/:runId/subagents', (req, res, next) => this.subagents.handle('spawn', req, res, next));
    this.router.get('/:runId/subagents', (req, res, next) => this.subagents.handle('list', req, res, next));

    this.router.post(
      "/",
      (req, res) => this.runsController.createRun(req, res)
    );
    this.router.get(
      "/",
      (req, res) => this.runsController.listRuns(req, res)
    );
    this.router.get(
      "/:runId",
      (req, res) => this.runsController.getRun(req, res)
    );
    this.router.get(
      "/:runId/recovery",
      (req, res) => this.runsController.getRunRecovery(req, res)
    );
    this.router.get(
      '/:runId/tool-results/:checkpointId/:providerCallId',
      (req, res) => this.runsController.getRunToolResult(req, res)
    );
    this.router.get(
      '/:runId/inspection',
      (req, res) => this.runsController.getRunInspection(req, res)
    );
    this.router.get(
      '/:runId/execution',
      (req, res) => this.runsController.getRunExecutionStatus(req, res)
    );
    this.router.post(
      '/:runId/resume',
      (req, res) => this.runsController.resumeInterruptedRun(req, res)
    );
    this.router.post('/:runId/execution/extend', (req, res) => this.runsController.extendBudget(req, res, 'execution'));
    this.router.post('/:runId/budget/extend', (req, res) => this.runsController.extendBudget(req, res, 'shared'));
    this.router.get(
      "/:runId/events",
      (req, res) => this.runsController.getRunEvents(req, res)
    );
    this.router.get(
      "/:runId/result",
      (req, res) => this.runsController.getRunResult(req, res)
    );
    this.router.post(
      "/:runId/approvals/:approvalRequestId/approve",
      (req, res) => this.runsController.approveRunApproval(req, res)
    );
    this.router.post(
      "/:runId/approvals/:approvalRequestId/reject",
      (req, res) => this.runsController.rejectRunApproval(req, res)
    );
    this.router.post(
      "/:runId/cancel",
      (req, res) => this.runsController.cancelRun(req, res)
    )
  }
}
