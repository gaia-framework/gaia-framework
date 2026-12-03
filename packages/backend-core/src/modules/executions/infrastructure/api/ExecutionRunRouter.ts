import express from "express";
import { inject, injectable } from "inversify";
import { ExecutionRunTypes } from "../di/types.js";
import { ExecutionRunController } from "./ExecutionRunController.js";

@injectable()
export class ExecutionRunRouter {
  public router = express.Router();

  constructor(
    @inject(ExecutionRunTypes.ExecutionRunController) private readonly executionRunController: ExecutionRunController,
  ) {
    this.initializeRoutes();
  }

  private initializeRoutes() {
    this.router.get(
      "/:runId",
      (req, res) => this.executionRunController.getExecutionRun(req, res)
    );
    this.router.get(
      "/",
      (req, res) => this.executionRunController.getRunsByTrigger(req, res)
    );
  }
}