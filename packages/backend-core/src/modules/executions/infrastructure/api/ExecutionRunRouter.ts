import express from "express";
import { inject, injectable } from "inversify";
import { SharedTypes } from "../../../../shared/di/types.js";
import type { AuthorizationMiddleware } from "../../../../shared/http/HttpMiddleware.js";
import { ExecutionRunTypes } from "../di/types.js";
import { ExecutionRunController } from "./ExecutionRunController.js";

@injectable()
export class ExecutionRunRouter {
  public router = express.Router();

  constructor(
    @inject(ExecutionRunTypes.ExecutionRunController) private readonly executionRunController: ExecutionRunController,
    @inject(SharedTypes.AdminAuthorizationMiddleware) authorization: AuthorizationMiddleware,
  ) {
    this.router.use((_req, res, next) => {
      res.set("Cache-Control", "no-store");
      next();
    });
    this.router.use(authorization.authorize);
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