import express from 'express';
import { inject, injectable } from 'inversify';
import CoreTypes from '../../../../di/types.js';
import { SubagentsController } from '../../controllers/subagents/SubagentsController.js';

@injectable()
export class SubagentsRouter {
  readonly router = express.Router();

  constructor(@inject(CoreTypes.SubagentsController) controller: SubagentsController) {
    this.router.get('/:subagentId', (req, res, next) => controller.handle('get', req, res, next));
    this.router.get('/:subagentId/runs', (req, res, next) => controller.handle('listRuns', req, res, next));
    this.router.post('/:subagentId/runs', (req, res, next) => controller.handle('createRun', req, res, next));
    this.router.post('/:subagentId/close', (req, res, next) => controller.handle('close', req, res, next));
  }
}
