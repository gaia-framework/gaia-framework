import express, { Router } from "express";
import { inject, injectable } from "inversify";
import { ToolsController } from "../../controllers/tools/ToolsController.js";
import CoreTypes from "../../../../di/types.js";

@injectable()
export class ToolsRouter {
  public router: Router;

  constructor(
    @inject(CoreTypes.ToolsController) private readonly toolsController: ToolsController,
  ) {
    this.router = express.Router();
    this.initializeRoutes();
  }

  private initializeRoutes() {
    this.router.get('/', async (req, res) => this.toolsController.list(req, res));
  }
}