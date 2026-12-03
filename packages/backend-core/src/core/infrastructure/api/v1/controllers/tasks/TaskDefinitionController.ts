import { inject, injectable } from "inversify";
import { Response } from "express";
import { LoggerService } from "../../../../../domain/ports/services/LoggerService.js";
import { TaskDefinitionService } from "../../../../../application/services/tasks/TaskDefinitionService.js";
import CoreTypes from "../../../../di/types.js";
import { AuthenticatedRequest } from "../../../../../../shared/types/authTypes.js";
import {
  CreateTaskDefinitionRequestSchema,
  UpdateTaskDefinitionRequestSchema,
} from "../../requests/tasks/TaskDefinitionRequestSchema.js";

@injectable()
export class TaskDefinitionController {
  constructor(
    @inject(CoreTypes.TaskDefinitionService)
    private readonly taskDefinitionService: TaskDefinitionService,
    @inject(CoreTypes.LoggerService)
    private readonly loggerService: LoggerService,
  ) {}

  private getSingleParam(value: string | string[] | undefined, name: string): string {
    if (typeof value === "string") {
      return value;
    }

    throw new Error(`Invalid ${name} route parameter`);
  }

  async createTask(req: AuthenticatedRequest, res: Response) {
    try {
      if (!req.userId) {
        res.status(401).json({ error: "Unauthorized" });
        return;
      }

      const parsed = CreateTaskDefinitionRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error });
        return;
      }

      const { conversationId, ...input } = parsed.data;
      const task = await this.taskDefinitionService.createTask(req.userId, input, { conversationId });
      res.status(201).json(this.withoutInternalVersion(task));
    } catch (error: any) {
      this.loggerService.error("[TaskDefinitionController] Failed to create scheduled task", {
        error: error?.message || String(error),
      });
      res.status(400).json({ error: error?.message || String(error) });
    }
  }

  async listTasks(req: AuthenticatedRequest, res: Response) {
    if (!req.userId) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }

    const tasks = await this.taskDefinitionService.listTasks(req.userId);
    res.status(200).json(tasks.map(task => this.withoutInternalVersion(task)));
  }

  async getTask(req: AuthenticatedRequest, res: Response) {
    if (!req.userId) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }

    const taskId = this.getSingleParam(req.params.taskId, "taskId");
    const task = await this.taskDefinitionService.getTask(taskId, req.userId);
    if (!task) {
      res.status(404).json({ error: "Scheduled task not found" });
      return;
    }

    res.status(200).json(this.withoutInternalVersion(task));
  }

  async updateTask(req: AuthenticatedRequest, res: Response) {
    try {
      if (!req.userId) {
        res.status(401).json({ error: "Unauthorized" });
        return;
      }

      const taskId = this.getSingleParam(req.params.taskId, "taskId");
      const parsed = UpdateTaskDefinitionRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error });
        return;
      }

      const { conversationId, ...input } = parsed.data;
      const task = await this.taskDefinitionService.updateTask(taskId, req.userId, input, { conversationId });
      res.status(200).json(this.withoutInternalVersion(task));
    } catch (error: any) {
      this.loggerService.error("[TaskDefinitionController] Failed to update scheduled task", {
        taskId: req.params.taskId,
        error: error?.message || String(error),
      });
      res.status(400).json({ error: error?.message || String(error) });
    }
  }

  async pauseTask(req: AuthenticatedRequest, res: Response) {
    try {
      if (!req.userId) {
        res.status(401).json({ error: "Unauthorized" });
        return;
      }

      const taskId = this.getSingleParam(req.params.taskId, "taskId");
      await this.taskDefinitionService.pauseTask(taskId, req.userId);
      res.status(204).send();
    } catch (error: any) {
      res.status(400).json({ error: error?.message || String(error) });
    }
  }

  async resumeTask(req: AuthenticatedRequest, res: Response) {
    try {
      if (!req.userId) {
        res.status(401).json({ error: "Unauthorized" });
        return;
      }

      const taskId = this.getSingleParam(req.params.taskId, "taskId");
      const task = await this.taskDefinitionService.resumeTask(taskId, req.userId);
      res.status(200).json(this.withoutInternalVersion(task));
    } catch (error: any) {
      res.status(400).json({ error: error?.message || String(error) });
    }
  }

  async cancelTask(req: AuthenticatedRequest, res: Response) {
    try {
      if (!req.userId) {
        res.status(401).json({ error: "Unauthorized" });
        return;
      }

      const taskId = this.getSingleParam(req.params.taskId, "taskId");
      await this.taskDefinitionService.cancelTask(taskId, req.userId);
      res.status(204).send();
    } catch (error: any) {
      res.status(400).json({ error: error?.message || String(error) });
    }
  }

  async deleteTask(req: AuthenticatedRequest, res: Response) {
    try {
      if (!req.userId) {
        res.status(401).json({ error: "Unauthorized" });
        return;
      }

      const taskId = this.getSingleParam(req.params.taskId, "taskId");
      await this.taskDefinitionService.deleteTask(taskId, req.userId);
      res.status(204).send();
    } catch (error: any) {
      res.status(400).json({ error: error?.message || String(error) });
    }
  }

  async listExecutions(req: AuthenticatedRequest, res: Response) {
    try {
      if (!req.userId) {
        res.status(401).json({ error: "Unauthorized" });
        return;
      }

      const taskId = this.getSingleParam(req.params.taskId, "taskId");
      const executions = await this.taskDefinitionService.listExecutions(taskId, req.userId);
      res.status(200).json(executions.map(execution => this.withoutInternalVersion(execution)));
    } catch (error: any) {
      res.status(400).json({ error: error?.message || String(error) });
    }
  }

  async getExecution(req: AuthenticatedRequest, res: Response) {
    try {
      if (!req.userId) {
        res.status(401).json({ error: "Unauthorized" });
        return;
      }

      const taskId = this.getSingleParam(req.params.taskId, "taskId");
      const executionId = this.getSingleParam(req.params.executionId, "executionId");
      const execution = await this.taskDefinitionService.getExecution(taskId, executionId, req.userId);
      if (!execution) {
        res.status(404).json({ error: "Task execution not found" });
        return;
      }

      res.status(200).json(this.withoutInternalVersion(execution));
    } catch (error: any) {
      res.status(400).json({ error: error?.message || String(error) });
    }
  }

  private withoutInternalVersion<T extends { version?: number }>(value: T): Omit<T, "version"> {
    const { version: _version, ...response } = value;
    return response;
  }
}
