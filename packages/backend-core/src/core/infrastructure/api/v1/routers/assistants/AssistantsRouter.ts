import express, { Router } from "express";
import { AssistantsController } from "../../controllers/assistants/AssistantsController.js";
import { inject, injectable } from 'inversify';
import CoreTypes from "../../../../di/types.js";

@injectable()
export class AssistantsRouter {
  public router = express.Router();

  constructor(
    @inject(CoreTypes.AssistantsController) private readonly assistantController: AssistantsController
  ) {
    this.router = Router();
    this.initializeRoutes();
  }

  private initializeRoutes() {
    this.router.get('/', (req, res, next) => this.assistantController.listAssistants(req, res, next));
    this.router.post('/', (req, res, next) => this.assistantController.createAssistant(req, res, next));
    this.router.get('/:assistantId', (req, res, next) => this.assistantController.getAssistant(req, res, next));
    this.router.patch('/:assistantId', (req, res, next) => this.assistantController.updateAssistant(req, res, next));
    this.router.delete('/:assistantId', (req, res, next) => this.assistantController.deleteAssistant(req, res, next));
  }
}
