import express from 'express';
import { inject, injectable } from 'inversify';
import { SharedTypes } from '../../../../../shared/di/types.js';
import type { AuthenticationMiddleware } from '../../../../../shared/http/HttpMiddleware.js';
import { ComputersController } from './ComputersController.js';

@injectable()
export class ComputersRouter {
  readonly router = express.Router();

  constructor(
    @inject(ComputersController) controller: ComputersController,
    @inject(SharedTypes.AuthMiddleware) auth: AuthenticationMiddleware,
  ) {
    this.router.use(auth.authenticate);
    this.router.get('/', (req, res) => controller.list(req, res));
    this.router.put('/preference', (req, res) => controller.preference(req, res));
    this.router.post('/', (req, res) => controller.create(req, res));
    this.router.get('/:computerId', (req, res) => controller.inspect(req, res));
    this.router.get('/:computerId/workspaces', (req, res) => controller.workspaces(req, res));
    this.router.post('/:computerId/operations', (req, res) => controller.operate(req, res));
    this.router.post('/:computerId/capacity', (req, res) => controller.approveCapacity(req, res));
    this.router.get('/:computerId/capacity', (req, res) => controller.inspectCapacity(req, res));
    this.router.post('/:computerId/capacity/initial-dispositions', (req, res) => controller.approveInitialDisposition(req, res));
  }
}
