import express from 'express';
import { ModelsController } from '../../controllers/models/ModelsController.js';
import { inject, injectable } from 'inversify';
import CoreTypes from '../../../../di/types.js';

@injectable()
export class ModelsRouter {
  public router = express.Router();

  constructor(@inject(CoreTypes.ModelsController) private readonly modelsController: ModelsController) {
    this.initializeRoutes();
  }

  initializeRoutes() {
    this.router.get('/', (req, res) =>this.modelsController.getModels(req, res));
  }
}