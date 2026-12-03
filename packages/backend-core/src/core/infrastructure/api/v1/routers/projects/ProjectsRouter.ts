import express from 'express';
import { inject, injectable } from 'inversify';
import CoreTypes from '../../../../di/types.js';
import { ProjectsController } from '../../controllers/projects/ProjectsController.js';

@injectable()
export class ProjectsRouter {
  readonly router = express.Router();

  constructor(
    @inject(CoreTypes.ProjectsController) controller: ProjectsController,
  ) {
    this.router.get('/', controller.list);
    this.router.post('/', controller.create);
    this.router.get('/:id', controller.get);
    this.router.patch('/:id', controller.update);
    this.router.delete('/:id', controller.delete);
    this.router.put('/conversations/:id', controller.move);
  }
}
