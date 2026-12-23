import express from 'express';
import { inject, injectable } from 'inversify';
import { AgentTeamsController } from '../../controllers/subagents/AgentTeamsController.js';

@injectable()
export class AgentTeamsRouter {
  readonly router = express.Router();

  constructor(@inject(AgentTeamsController) controller: AgentTeamsController) {
    this.router.get('/', (req, res, next) => controller.handle('capabilities', req, res, next));
    this.router.post('/', (req, res, next) => controller.handle('createPreset', req, res, next));
    this.router.put('/:id', (req, res, next) => controller.handle('replacePreset', req, res, next));
    this.router.delete('/:id', (req, res, next) => controller.handle('deletePreset', req, res, next));
  }
}
