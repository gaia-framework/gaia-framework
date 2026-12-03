import express from "express";
import { inject, injectable } from "inversify";
import CoreTypes from "../../../../di/types.js";
import { TaskDefinitionController } from "../../controllers/tasks/TaskDefinitionController.js";

@injectable()
export class TaskDefinitionsRouter {
  public readonly router = express.Router();

  constructor(
    @inject(CoreTypes.TaskDefinitionController)
    private readonly taskDefinitionController: TaskDefinitionController,
  ) {
    this.initializeRoutes();
  }

  private initializeRoutes(): void {
    this.router.post("/", (req, res) => this.taskDefinitionController.createTask(req, res));
    this.router.get("/", (req, res) => this.taskDefinitionController.listTasks(req, res));
    this.router.get("/:taskId", (req, res) => this.taskDefinitionController.getTask(req, res));
    this.router.put("/:taskId", (req, res) => this.taskDefinitionController.updateTask(req, res));
    this.router.post("/:taskId/pause", (req, res) => this.taskDefinitionController.pauseTask(req, res));
    this.router.post("/:taskId/resume", (req, res) => this.taskDefinitionController.resumeTask(req, res));
    this.router.post("/:taskId/cancel", (req, res) => this.taskDefinitionController.cancelTask(req, res));
    this.router.delete("/:taskId", (req, res) => this.taskDefinitionController.deleteTask(req, res));
    this.router.get("/:taskId/executions", (req, res) => this.taskDefinitionController.listExecutions(req, res));
    this.router.get("/:taskId/executions/:executionId", (req, res) => this.taskDefinitionController.getExecution(req, res));
  }
}
